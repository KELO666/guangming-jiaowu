import test from 'node:test'
import assert from 'node:assert/strict'
import {
  previewNegativeOffset,
  computeOffsetPlan,
  computeSettleOldPackagePlan,
  computeAttendanceReset,
  bundleStatus,
  pickPackage,
} from '../src/lib/logic.js'
import { remaining, round2, unitPrice } from '../src/lib/core.js'

const STU = 'stu-1'
const COURSE = 'course-iq'
const OTHER_COURSE = 'course-go'

test('previewNegativeOffset 统计同课程各池欠费并按新包上限截断', () => {
  const packages = [
    { id: 'p1', studentId: STU, courseId: COURSE, kind: 'formal', totalHours: 18, usedHours: 22, price: 6200, purchasedAt: '2026-09-01' },
    { id: 'p2', studentId: STU, courseId: COURSE, kind: 'gift', totalHours: 4, usedHours: 4, price: 0, purchasedAt: '2026-09-01' },
    { id: 'p3', studentId: STU, courseId: OTHER_COURSE, kind: 'formal', totalHours: 10, usedHours: 14, price: 3000, purchasedAt: '2026-09-01' },
  ]
  const full = previewNegativeOffset({ packages, studentId: STU, courseId: COURSE, formalHours: 84, giftHours: 16 })
  assert.equal(full.formalDebt, 4)
  assert.equal(full.giftDebt, 0)
  assert.equal(full.formalOffset, 4)
  assert.equal(full.totalOffset, 4)

  const partial = previewNegativeOffset({ packages, studentId: STU, courseId: COURSE, formalHours: 2, giftHours: 10 })
  assert.equal(partial.formalOffset, 2)
  assert.equal(partial.giftOffset, 0)
  assert.equal(partial.totalOffset, 2)
})

test('computeOffsetPlan（1A）：录入新包自动转挂最近超扣记录并按新包单价重算', () => {
  const oldPkg = {
    id: 'old-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 18,
    usedHours: 22, // 剩 -4
    price: 6200,
    purchasedAt: '2026-09-01',
    note: '',
  }
  const newPkg = {
    id: 'new-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 84,
    usedHours: 0,
    price: 28564,
    purchasedAt: '2026-12-04',
    note: '续费',
  }
  const sessions = [
    { id: 's1', date: '2026-11-20', startTime: '17:20' },
    { id: 's2', date: '2026-11-27', startTime: '17:20' },
    { id: 's3', date: '2026-12-04', startTime: '17:20' },
  ]
  const attendance = [
    { id: 'a1', sessionId: 's1', studentId: STU, packageId: 'old-f', hours: 2, amount: 688.88, marked: true, markedAt: '2026-11-20T12:00:00Z' },
    { id: 'a2', sessionId: 's2', studentId: STU, packageId: 'old-f', hours: 2, amount: 688.88, marked: true, markedAt: '2026-11-27T12:00:00Z' },
    { id: 'a3', sessionId: 's3', studentId: STU, packageId: 'old-f', hours: 2, amount: 688.88, marked: true, markedAt: '2026-12-04T12:00:00Z' },
  ]

  const plan = computeOffsetPlan({
    newPackages: [newPkg],
    allPackages: [oldPkg],
    attendance,
    sessions,
  })

  assert.equal(plan.settledHours, 4)
  assert.equal(plan.transferredCount, 2)
  assert.equal(plan.transferredHours, 4)
  assert.equal(plan.fallbackHours, 0)

  // 转挂最近的 s3、s2，不碰更早的 s1
  assert.deepEqual(
    plan.attendanceUpdates.map((u) => u.id),
    ['a3', 'a2']
  )
  const expectedAmount = round2(unitPrice(newPkg) * 2) // 340.05 * 2 = 680.1
  assert.equal(plan.attendanceUpdates[0].packageId, 'new-f')
  assert.equal(plan.attendanceUpdates[0].amount, expectedAmount)

  const oldPatch = plan.packageUpdates.find((p) => p.id === 'old-f')
  const newPatch = plan.packageUpdates.find((p) => p.id === 'new-f')
  assert.equal(oldPatch.usedHours, 18) // 剩余 0
  assert.equal(newPatch.usedHours, 4)  // 剩余 80
  assert.equal(newPatch.note, undefined)

  // 验证转挂后撤销点名能够正确回冲新课包
  const afterAtt = attendance.map((a) => {
    const u = plan.attendanceUpdates.find((x) => x.id === a.id)
    return u ? { ...a, ...u } : a
  })
  const reset = computeAttendanceReset(afterAtt.filter((a) => a.sessionId === 's3'))
  assert.deepEqual(reset.deltas, [{ id: 'new-f', hours: -2 }])
})

test('computeOffsetPlan（1A 跨界零头）：半节超扣自动平账并记录备注，不强拆整节课', () => {
  const oldPkg = {
    id: 'old-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 18,
    usedHours: 21, // 剩 -3（1 节 2h + 1h 零头）
    price: 6200,
    purchasedAt: '2026-09-01',
    note: '',
  }
  const newPkg = {
    id: 'new-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 84,
    usedHours: 0,
    price: 28564,
    purchasedAt: '2026-12-04',
    note: '',
  }
  const sessions = [
    { id: 's1', date: '2026-11-27', startTime: '17:20' },
    { id: 's2', date: '2026-12-04', startTime: '17:20' },
  ]
  const attendance = [
    { id: 'a1', sessionId: 's1', studentId: STU, packageId: 'old-f', hours: 2, amount: 688.88, marked: true },
    { id: 'a2', sessionId: 's2', studentId: STU, packageId: 'old-f', hours: 2, amount: 688.88, marked: true },
  ]

  const plan = computeOffsetPlan({
    newPackages: [newPkg],
    allPackages: [oldPkg],
    attendance,
    sessions,
  })

  assert.equal(plan.settledHours, 3)
  assert.equal(plan.transferredCount, 1)
  assert.equal(plan.transferredHours, 2)
  assert.equal(plan.fallbackHours, 1)
  assert.equal(plan.attendanceUpdates.length, 1)
  assert.equal(plan.attendanceUpdates[0].id, 'a2')

  const oldPatch = plan.packageUpdates.find((p) => p.id === 'old-f')
  const newPatch = plan.packageUpdates.find((p) => p.id === 'new-f')
  assert.equal(oldPatch.usedHours, 18)
  assert.equal(newPatch.usedHours, 3)
  assert.match(newPatch.note, /含抵扣旧包欠费 1 课时/)
})

test('computeOffsetPlan：不跨池、不足时部分抵扣', () => {
  const oldFormal = {
    id: 'old-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 10,
    usedHours: 16, // -6
    price: 3000,
    purchasedAt: '2026-09-01',
  }
  const newFormal = {
    id: 'new-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 4,
    usedHours: 0,
    price: 1200,
    purchasedAt: '2026-12-01',
  }
  const newGift = {
    id: 'new-g',
    studentId: STU,
    courseId: COURSE,
    kind: 'gift',
    totalHours: 10,
    usedHours: 0,
    price: 0,
    purchasedAt: '2026-12-01',
  }

  const plan = computeOffsetPlan({
    newPackages: [newFormal, newGift],
    allPackages: [oldFormal],
    attendance: [],
    sessions: [],
  })

  assert.equal(plan.settledHours, 4)
  assert.equal(plan.fallbackHours, 4)
  assert.equal(plan.packageUpdates.find((p) => p.id === 'old-f').usedHours, 12) // 10 - 12 = -2
  assert.equal(plan.packageUpdates.find((p) => p.id === 'new-f').usedHours, 4)  // 剩 0
  assert.equal(plan.packageUpdates.find((p) => p.id === 'new-g'), undefined)   // 赠送池未动
})

test('computeSettleOldPackagePlan：存量先买新包、后一键抵扣旧负包', () => {
  const oldPkg = {
    id: 'old-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 18,
    usedHours: 22, // -4
    price: 6200,
    purchasedAt: '2026-09-01',
  }
  const newPkg = {
    id: 'new-f',
    studentId: STU,
    courseId: COURSE,
    kind: 'formal',
    totalHours: 84,
    usedHours: 0,
    price: 28564,
    purchasedAt: '2026-12-04',
  }
  const sessions = [
    { id: 's1', date: '2026-11-28', startTime: '17:20' },
    { id: 's2', date: '2026-12-03', startTime: '17:20' },
  ]
  const attendance = [
    { id: 'a1', sessionId: 's1', studentId: STU, packageId: 'old-f', hours: 2, amount: 688.88, marked: true },
    { id: 'a2', sessionId: 's2', studentId: STU, packageId: 'old-f', hours: 2, amount: 688.88, marked: true },
  ]

  const plan = computeSettleOldPackagePlan({
    oldPkg,
    allPackages: [oldPkg, newPkg],
    attendance,
    sessions,
  })

  assert.equal(plan.settledHours, 4)
  assert.equal(plan.transferredCount, 2)
  assert.equal(plan.packageUpdates.find((p) => p.id === 'old-f').usedHours, 18)
  assert.equal(plan.packageUpdates.find((p) => p.id === 'new-f').usedHours, 4)
  assert.equal(remaining({ ...oldPkg, usedHours: 18 }), 0)
  assert.equal(remaining({ ...newPkg, usedHours: 4 }), 80)

  // 无可用正余额包时返回 0
  const none = computeSettleOldPackagePlan({
    oldPkg,
    allPackages: [oldPkg],
    attendance,
    sessions,
  })
  assert.equal(none.settledHours, 0)
})

test('bundleStatus 区分 active / negative / exhausted 状态', () => {
  assert.equal(
    bundleStatus({
      formal: { totalHours: 18, usedHours: 22 },
      gift: { totalHours: 4, usedHours: 4 },
    }),
    'negative'
  )
  assert.equal(
    bundleStatus({
      formal: { totalHours: 18, usedHours: 18 },
      gift: { totalHours: 4, usedHours: 4 },
    }),
    'exhausted'
  )
  assert.equal(
    bundleStatus({
      formal: { totalHours: 18, usedHours: 18 },
      gift: { totalHours: 4, usedHours: 2 },
    }),
    'active'
  )
  assert.equal(
    bundleStatus({
      formal: { totalHours: 84, usedHours: 0 },
      gift: { totalHours: 16, usedHours: 0 },
    }),
    'active'
  )
})

test('pickPackage 跳过已归零旧包并选择新包', () => {
  const oldPkg = { id: 'p1', studentId: STU, courseId: COURSE, kind: 'formal', totalHours: 18, usedHours: 18, purchasedAt: '2026-09-01' }
  const newPkg = { id: 'p2', studentId: STU, courseId: COURSE, kind: 'formal', totalHours: 84, usedHours: 4, purchasedAt: '2026-12-04' }
  const picked = pickPackage([oldPkg, newPkg], { studentId: STU, courseId: COURSE, pool: 'formal' })
  assert.equal(picked?.id, 'p2')
})
