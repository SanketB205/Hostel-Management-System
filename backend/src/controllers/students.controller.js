import bcrypt from 'bcryptjs';
import { Op } from 'sequelize';
import { sequelize } from '../config/database.js';
import { BedAllocation, Room, Student, User, StudentAttendance, Floor, HostelBlock, Payment, Department, Course, RegistrationSequence } from '../models/index.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { env } from '../config/env.js';
import { getStudentFinancialSummary } from '../services/finance.service.js';
import {
  createNotification,
  createNotificationsForRecipients,
  getActiveUserIdsByRoles,
} from '../services/notification.service.js';

// Validated transfer reasons for room_changed notifications
const VALID_TRANSFER_REASONS = ['Maintenance', 'Reserved'];

const VALID_YEARS = ['1st Year', '2nd Year', '3rd Year', '4th Year', '5th Year'];

// Converts any date string (YYYY-MM-DD or ISO) → DDMMYYYY password
const dobPassword = (dateOfBirth) => {
  // Slice first 10 chars handles both "2005-02-20" and "2005-02-20T00:00:00.000Z"
  const dateStr = String(dateOfBirth).slice(0, 10);
  const [year, month, day] = dateStr.split('-');
  if (!year || !month || !day) return dateStr; // fallback — won't match but avoids crash
  return `${day}${month}${year}`;
};

/** Get local calendar date as YYYY-MM-DD (avoids UTC offset shifts) */
export const getLocalDateString = (d = new Date()) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// ── List all students ─────────────────────────────────────────────────────────

export const listStudents = asyncHandler(async (req, res) => {
  if (req.user?.role === 'student') {
    return res.status(403).json({ message: 'Access denied.' });
  }

  const students = await Student.findAll({
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['role'],
        where: { role: 'student' }
      },
      {
        model: BedAllocation,
        as: 'allocations',
        where: { status: 'active' },
        required: false,
        include: [{
          model: Room,
          as: 'room',
          include: [{
            model: Floor,
            as: 'floor',
            include: [{
              model: HostelBlock,
              as: 'block'
            }]
          }]
        }],
      },
      { model: Department, as: 'departmentDetails', required: false },
      { model: Course, as: 'courseDetails', required: false },
    ],
    order: [['registrationNumber', 'ASC']],
  });

  // Use req.query.date if provided, otherwise default to today
  const targetDate = req.query.date || getLocalDateString();
  const attendances = await StudentAttendance.findAll({
    where: { attendanceDate: targetDate },
  });

  const attendanceMap = {};
  attendances.forEach((a) => {
    attendanceMap[a.studentId] = a.status;
  });

  const data = students.map((s) => {
    const sJson = s.toJSON();
    sJson.status = attendanceMap[s.id] || 'Not Marked';
    return sJson;
  });

  res.json({ data });
});

// ── Get single student ────────────────────────────────────────────────────────

export const getStudent = asyncHandler(async (req, res) => {
  if (req.user?.role === 'student') {
    const ownStudent = await Student.findOne({ where: { userId: req.user.id } });
    if (!ownStudent || ownStudent.id !== req.params.id) {
      return res.status(403).json({ message: 'Access denied.' });
    }
  } else if (req.user?.role !== 'admin' && req.user?.role !== 'rector') {
    return res.status(403).json({ message: 'Access denied.' });
  }

  const student = await Student.findByPk(req.params.id, {
    include: [
      {
        model: BedAllocation,
        as: 'allocations',
        required: false,
        include: [{
          model: Room,
          as: 'room',
          include: [{
            model: Floor,
            as: 'floor',
            include: [{
              model: HostelBlock,
              as: 'block'
            }]
          }]
        }],
        order: [['allocatedAt', 'DESC']],
      },
      {
        model: Payment,
        as: 'payments',
        required: false,
      },
      {
        model: StudentAttendance,
        as: 'attendances',
        required: false,
      },
      { model: Department, as: 'departmentDetails', required: false },
      { model: Course, as: 'courseDetails', required: false },
    ],
  });
  if (!student) return res.status(404).json({ message: 'Student not found.' });

  const today = req.query.date || getLocalDateString();
  const attendance = await StudentAttendance.findOne({
    where: { studentId: student.id, attendanceDate: today },
  });

  const studentJson = student.toJSON();
  studentJson.attendanceStatus = attendance ? attendance.status : 'Not Marked';
  studentJson.status = attendance ? attendance.status : (student.status || 'Not Marked');

  res.json({ data: studentJson });
});

// Helper: resolve and validate departmentId/courseId/yearOfStudy from body
async function resolveAcademicFields(body) {
  const { departmentId, courseId, yearOfStudy } = body;
  const resolved = {};

  if (departmentId) {
    const dept = await Department.findByPk(departmentId);
    if (!dept) throw Object.assign(new Error('Selected department not found.'), { status: 400 });
    resolved.departmentId = dept.id;
    resolved.department = dept.name; // keep legacy string
  }

  if (courseId) {
    const course = await Course.findByPk(courseId);
    if (!course) throw Object.assign(new Error('Selected course not found.'), { status: 400 });
    if (departmentId && course.departmentId !== departmentId) {
      throw Object.assign(new Error('Selected course does not belong to the selected department.'), { status: 400 });
    }
    resolved.courseId = course.id;
    resolved.course = course.name; // keep legacy string
  }

  if (yearOfStudy) {
    if (!VALID_YEARS.includes(yearOfStudy)) {
      throw Object.assign(new Error(`Year of study must be one of: ${VALID_YEARS.join(', ')}.`), { status: 400 });
    }
    resolved.yearOfStudy = yearOfStudy;
    resolved.year = yearOfStudy; // keep legacy string
  }

  return resolved;
}

// ── Registration Number Sequence Helpers ─────────────────────────────────────

// Helper: atomically generate next student registration number (HS-YY-NNN)
export async function generateNextRegistrationNumber(transaction) {
  const year = String(new Date().getFullYear()).slice(-2);

  let sequence = await RegistrationSequence.findOne({
    where: { year },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!sequence) {
    // Check if any existing student has HS-YY-NNN format to seed starting counter
    const existing = await Student.findAll({
      where: {
        registrationNumber: {
          [Op.like]: `HS-${year}-%`,
        },
      },
      attributes: ['registrationNumber'],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    let maxNum = 0;
    for (const s of existing) {
      const parts = String(s.registrationNumber || '').split('-');
      if (parts.length === 3 && parts[0] === 'HS' && parts[1] === year) {
        const num = parseInt(parts[2], 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }

    sequence = await RegistrationSequence.create({
      year,
      lastNumber: maxNum,
    }, { transaction });
  }

  const nextNumber = sequence.lastNumber + 1;
  await sequence.update({ lastNumber: nextNumber }, { transaction });

  return `HS-${year}-${String(nextNumber).padStart(3, '0')}`;
}

// Handler: preview next registration number without incrementing counter
export const getNextRegistrationNumberPreview = asyncHandler(async (req, res) => {
  const year = String(new Date().getFullYear()).slice(-2);
  const sequence = await RegistrationSequence.findByPk(year);

  let nextNumber = 1;
  if (sequence) {
    nextNumber = sequence.lastNumber + 1;
  } else {
    const existing = await Student.findAll({
      where: {
        registrationNumber: {
          [Op.like]: `HS-${year}-%`,
        },
      },
      attributes: ['registrationNumber'],
    });
    let maxNum = 0;
    for (const s of existing) {
      const parts = String(s.registrationNumber || '').split('-');
      if (parts.length === 3 && parts[0] === 'HS' && parts[1] === year) {
        const num = parseInt(parts[2], 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }
    nextNumber = maxNum + 1;
  }

  const registrationNumber = `HS-${year}-${String(nextNumber).padStart(3, '0')}`;
  res.json({ registrationNumber });
});

// ── Create student ────────────────────────────────────────────────────────────

export const createStudent = asyncHandler(async (req, res) => {
  const { firstName, lastName, dateOfBirth, email, course, year, totalBillable } = req.body;
  if (!firstName || !lastName || !dateOfBirth || !email || !course || !year) {
    return res.status(400).json({ message: 'Name, date of birth, email, course, and year are required.' });
  }

  // Validate totalBillable if provided
  if (totalBillable !== undefined && totalBillable !== null && totalBillable !== '') {
    const billable = parseFloat(totalBillable);
    if (isNaN(billable) || billable < 0) {
      return res.status(400).json({ message: 'Total billable must be a valid non-negative amount.' });
    }
  }

  // Validate payments if provided
  const payments = req.body.payments || [];
  if (payments.length > 0) {
    const billableAmount = parseFloat(totalBillable || 0);
    let totalPaymentAmount = 0;

    for (const payment of payments) {
      // Validate payment has required fields
      if (!payment.amount || parseFloat(payment.amount) <= 0) {
        return res.status(400).json({ message: 'Each payment must have a valid positive amount.' });
      }
      if (!payment.paymentMode) {
        return res.status(400).json({ message: 'Each payment must have a payment mode.' });
      }

      totalPaymentAmount += parseFloat(payment.amount);
    }

    // Validate total initial payments don't exceed totalBillable
    if (totalPaymentAmount > billableAmount) {
      return res.status(400).json({ 
        message: `Total initial payment amount ₹${totalPaymentAmount.toLocaleString('en-IN')} exceeds total billable amount ₹${billableAmount.toLocaleString('en-IN')}.` 
      });
    }
  }

  const academicFields = await resolveAcademicFields(req.body);

  const result = await sequelize.transaction(async (transaction) => {
    // Atomically generate sequential registration number for current year
    const registrationNumber = await generateNextRegistrationNumber(transaction);

    // Password is always DDMMYYYY derived from date of birth — no overrides
    const user = await User.create({
      email,
      passwordHash: await bcrypt.hash(dobPassword(dateOfBirth), 12),
      role: 'student',
    }, { transaction });

    const student = await Student.create({
      ...req.body,
      ...academicFields,
      status: 'Not Marked',
      registrationNumber,
      userId: user.id,
    }, { transaction });

    // Create initial payments if provided
    if (payments.length > 0) {
      for (let i = 0; i < payments.length; i++) {
        const payment = payments[i];
        await Payment.create({
          studentId: student.id,
          receiptNo: `${registrationNumber}-${Date.now()}-${i + 1}`, // Generate unique receipt number
          amount: parseFloat(payment.amount),
          paymentMode: payment.paymentMode || 'Cash',
          status: 'Success', // Initial payments are marked as successful
          transactionId: payment.transactionId || payment.reference || null,
          paymentDate: payment.paymentDate || payment.date || new Date(),
          notes: payment.notes || null,
          receivedBy: payment.receivedBy || 'Admin',
        }, { transaction });
      }
    }

    const allocationData = req.body.allocation;
    if (!allocationData) {
      // Fetch student with payments for response
      const studentWithPayments = await Student.findByPk(student.id, {
        include: [{ model: Payment, as: 'payments' }],
        transaction
      });
      return studentWithPayments;
    }

    const roomNumber = String(allocationData.roomNumber || '').trim().toUpperCase();
    const room = await Room.findOne({ where: { number: roomNumber }, transaction, lock: transaction.LOCK.UPDATE });
    if (!room) throw Object.assign(new Error('Selected room was not found in the database.'), { status: 404 });
    const isMaintenance = room.status === 'Maintenance' || room.operationalStatus === 'Maintenance';
    if (isMaintenance) throw Object.assign(new Error('Maintenance rooms cannot receive allocations.'), { status: 409 });

    const occupiedBeds = await BedAllocation.count({ where: { roomId: room.id, status: 'active' }, transaction });
    if (occupiedBeds >= room.capacity) throw Object.assign(new Error('Selected room is already full.'), { status: 409 });

    const occupiedBed = await BedAllocation.findOne({
      where: { roomId: room.id, bedNumber: allocationData.bedNumber, status: 'active' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (occupiedBed) throw Object.assign(new Error('Selected bed is already allocated.'), { status: 409 });

    await BedAllocation.create({
      studentId: student.id,
      roomId: room.id,
      bedNumber: allocationData.bedNumber,
      allocatedAt: allocationData.allocatedAt || new Date(),
    }, { transaction });

    await room.update({
      status: occupiedBeds + 1 >= room.capacity ? 'Full' : 'Occupied',
    }, { transaction });

    // Fetch student with payments for response
    const studentWithPayments = await Student.findByPk(student.id, {
      include: [{ model: Payment, as: 'payments' }],
      transaction
    });
    return studentWithPayments;
  });

  res.status(201).json({ data: result });
});

// ── Update student status (rector attendance) ─────────────────────────────────

export const updateStudentStatus = asyncHandler(async (req, res) => {
  const { status, date } = req.body;
  const validStatuses = ['Present', 'Absent', 'Outing', 'Leave', 'Late', 'Not Marked'];
  if (!status || !validStatuses.includes(status)) {
    return res.status(400).json({ message: `Status must be one of: ${validStatuses.join(', ')}.` });
  }

  const student = await Student.findByPk(req.params.id);
  if (!student) return res.status(404).json({ message: 'Student not found.' });

  const targetDate = date || getLocalDateString();

  const [attendance, created] = await StudentAttendance.findOrCreate({
    where: {
      studentId: student.id,
      attendanceDate: targetDate,
    },
    defaults: {
      studentId: student.id,
      attendanceDate: targetDate,
      status,
    },
  });

  // Capture previous status BEFORE updating (needed for change detection)
  const previousStatus = created ? null : attendance.status;

  if (!created) {
    await attendance.update({ status });
  }

  await student.update({ status });

  // ── Attendance Notifications ──────────────────────────────────────────────
  // Rules:
  //  1. Student must have a linked userId
  //  2. Status must have actually changed (or be a new meaningful record)
  //  3. Notifications fire AFTER all DB operations succeed
  try {
    const statusChanged = created
      ? status !== 'Not Marked'       // new record — notify if meaningful
      : status !== previousStatus;    // correction — notify only if different

    if (student.userId && statusChanged) {
      const dateFormatted = new Date(targetDate).toLocaleDateString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric',
      });

      let notifType    = null;
      let notifTitle   = '';
      let notifMessage = '';

      if (!created && previousStatus && previousStatus !== 'Not Marked' && status !== 'Not Marked') {
        // Existing meaningful record changed to a different meaningful status
        // e.g. Absent→Present, Present→Late, Leave→Absent
        notifType    = 'attendance_updated';
        notifTitle   = `Attendance Updated — ${dateFormatted}`;
        notifMessage = `Your attendance for ${dateFormatted} has been updated from ${previousStatus} to ${status}.`;
      } else {
        // New record OR transition from/to 'Not Marked' — use the specific event type
        switch (status) {
          case 'Absent':
            notifType    = 'student_absent';
            notifTitle   = `Attendance Marked Absent — ${dateFormatted}`;
            notifMessage = `Your attendance has been marked Absent for ${dateFormatted}. Contact your rector if this is incorrect.`;
            break;
          case 'Late':
            notifType    = 'student_late';
            notifTitle   = `Late Arrival Recorded — ${dateFormatted}`;
            notifMessage = `Your attendance has been recorded as Late Entry for ${dateFormatted}.`;
            break;
          case 'Outing':
            notifType    = 'student_outing';
            notifTitle   = `Outing Recorded — ${dateFormatted}`;
            notifMessage = `Your outing has been recorded for ${dateFormatted}.`;
            break;
          case 'Leave':
            notifType    = 'leave_approved';
            notifTitle   = `Leave Approved — ${dateFormatted}`;
            notifMessage = `Your leave has been approved for ${dateFormatted}.`;
            break;
          case 'Present':
            notifType    = 'student_present';
            notifTitle   = `Attendance Marked Present — ${dateFormatted}`;
            notifMessage = `Your attendance has been marked Present for ${dateFormatted}.`;
            break;
          case 'Not Marked':
            // Not Marked does not warrant a notification
            break;
          default:
            break;
        }
      }

      if (notifType) {
        // eventKey is unique per student + date + resulting type
        // Acts as final deduplication guard if same update is submitted twice
        const eventKey = `attendance_${notifType}_${student.id}_${targetDate}`;

        await createNotification({
          recipientId:   student.userId,
          type:          notifType,
          title:         notifTitle,
          message:       notifMessage,
          referenceId:   attendance.id,
          referenceType: 'StudentAttendance',
          eventKey,
        });
      }
    }
  } catch (notifError) {
    // Notifications must never break attendance marking
    console.error('[Notification] Failed to send attendance notification:', notifError.message);
  }
  // ── End Attendance Notifications ─────────────────────────────────────────

  res.json({ data: { id: student.id, status, date: targetDate } });
});

export const resetStudentPassword = asyncHandler(async (req, res) => {
  const student = await Student.findByPk(req.params.id);
  if (!student) return res.status(404).json({ message: 'Student not found.' });

  const user = await User.scope('withPassword').findByPk(student.userId);
  if (!user) return res.status(404).json({ message: 'No login account linked to this student.' });

  // Always recompute from stored dateOfBirth (YYYY-MM-DD → DDMMYYYY)
  user.passwordHash = await bcrypt.hash(dobPassword(student.dateOfBirth), 12);
  await user.save();

  res.json({
    message: `Password reset to DOB format (DDMMYYYY) for ${student.firstName} ${student.lastName}.`,
  });
});

export const getAttendanceAnalytics = asyncHandler(async (req, res) => {
  const targetDate = req.query.date || getLocalDateString();
  const range = req.query.range || 'Today';

  const getPastDates = (endDateStr, daysCount) => {
    const dates = [];
    const [y, m, d] = endDateStr.split('-').map(Number);
    for (let i = daysCount - 1; i >= 0; i--) {
      const dt = new Date(y, m - 1, d - i);
      const year = dt.getFullYear();
      const month = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      dates.push(`${year}-${month}-${day}`);
    }
    return dates;
  };

  let datesInRange = [targetDate];
  if (range === '7D') {
    datesInRange = getPastDates(targetDate, 7);
  } else if (range === '30D') {
    datesInRange = getPastDates(targetDate, 30);
  }

  // 1. Fetch all students with active allocations
  const students = await Student.findAll({
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['role'],
        where: { role: 'student' }
      },
      {
        model: BedAllocation,
        as: 'allocations',
        where: { status: 'active' },
        required: false,
        include: [{
          model: Room,
          as: 'room',
          include: [{
            model: Floor,
            as: 'floor',
            include: [{
              model: HostelBlock,
              as: 'block'
            }]
          }]
        }]
      }
    ]
  });

  // 2. Fetch all attendance in datesInRange
  const targetAttendances = await StudentAttendance.findAll({
    where: {
      attendanceDate: { [Op.in]: datesInRange }
    }
  });

  const attendanceKeyMap = {};
  targetAttendances.forEach(a => {
    attendanceKeyMap[`${a.studentId}_${a.attendanceDate}`] = a.status;
  });

  // 3. Stats aggregated for datesInRange
  let present = 0, absent = 0, leave = 0, outing = 0, late = 0, pending = 0;
  if (range === 'Today') {
    students.forEach(s => {
      const status = attendanceKeyMap[`${s.id}_${targetDate}`] || 'Not Marked';
      if (status === 'Present') present++;
      else if (status === 'Absent') absent++;
      else if (status === 'Leave') leave++;
      else if (status === 'Outing') outing++;
      else if (status === 'Late') late++;
      else pending++;
    });
  } else {
    // For 7D and 30D: aggregate actual attendance records in the selected range
    targetAttendances.forEach(a => {
      if (a.status === 'Present') present++;
      else if (a.status === 'Absent') absent++;
      else if (a.status === 'Leave') leave++;
      else if (a.status === 'Outing') outing++;
      else if (a.status === 'Late') late++;
    });
    // Pending indicates students not marked on targetDate
    students.forEach(s => {
      const status = attendanceKeyMap[`${s.id}_${targetDate}`] || 'Not Marked';
      if (status === 'Not Marked') pending++;
    });
  }

  const total = students.length;
  const totalSlots = range === 'Today' ? total : (present + absent + leave + outing + late);
  const rate = totalSlots > 0 ? Math.round(((present + late + outing) / totalSlots) * 100) : 0;

  // 4. Course-wise Attendance
  const courseMap = {};
  students.forEach(s => {
    const course = s.course || 'Unknown';
    if (!courseMap[course]) {
      courseMap[course] = { total: 0, present: 0, absent: 0 };
    }
    datesInRange.forEach(date => {
      const status = attendanceKeyMap[`${s.id}_${date}`];
      if (status && status !== 'Not Marked') {
        courseMap[course].total++;
        if (['Present', 'Late', 'Outing'].includes(status)) {
          courseMap[course].present++;
        } else if (status === 'Absent') {
          courseMap[course].absent++;
        }
      } else if (range === 'Today') {
        courseMap[course].total++;
      }
    });
  });
  const courseAttendance = Object.entries(courseMap)
    .filter(([_, counts]) => counts.total > 0)
    .map(([course, counts]) => ({
      course,
      present: counts.present,
      absent: counts.absent,
      rate: counts.total > 0 ? Math.round((counts.present / counts.total) * 100) : 0
    }));

  // 5. Year-wise Attendance
  const yearMap = {};
  students.forEach(s => {
    const year = s.year || 'Unknown';
    if (!yearMap[year]) {
      yearMap[year] = { total: 0, present: 0, absent: 0 };
    }
    datesInRange.forEach(date => {
      const status = attendanceKeyMap[`${s.id}_${date}`];
      if (status && status !== 'Not Marked') {
        yearMap[year].total++;
        if (['Present', 'Late', 'Outing'].includes(status)) {
          yearMap[year].present++;
        } else if (status === 'Absent') {
          yearMap[year].absent++;
        }
      } else if (range === 'Today') {
        yearMap[year].total++;
      }
    });
  });
  const yearAttendance = Object.entries(yearMap)
    .filter(([_, counts]) => counts.total > 0)
    .map(([year, counts]) => ({
      year,
      present: counts.present,
      absent: counts.absent,
      rate: counts.total > 0 ? Math.round((counts.present / counts.total) * 100) : 0
    }));

  // 6. Block-wise Attendance
  const blockMap = {};
  students.forEach(s => {
    const block = s.allocations?.[0]?.room?.floor?.block?.name || 'Unassigned';
    if (!blockMap[block]) {
      blockMap[block] = { total: 0, present: 0, absent: 0 };
    }
    datesInRange.forEach(date => {
      const status = attendanceKeyMap[`${s.id}_${date}`];
      if (status && status !== 'Not Marked') {
        blockMap[block].total++;
        if (['Present', 'Late', 'Outing'].includes(status)) {
          blockMap[block].present++;
        } else if (status === 'Absent') {
          blockMap[block].absent++;
        }
      } else if (range === 'Today') {
        blockMap[block].total++;
      }
    });
  });
  const blockAttendance = Object.entries(blockMap)
    .filter(([_, counts]) => counts.total > 0)
    .map(([block, counts]) => ({
      block,
      present: counts.present,
      absent: counts.absent,
      rate: counts.total > 0 ? Math.round((counts.present / counts.total) * 100) : 0
    }));

  // 7. Last 7 Days dates
  const past7Days = getPastDates(targetDate, 7);
  const weeklyAttendances = await StudentAttendance.findAll({
    where: {
      attendanceDate: { [Op.in]: past7Days }
    }
  });

  const dailyStatsMap = {};
  past7Days.forEach(date => {
    dailyStatsMap[date] = { Present: 0, Absent: 0, Leave: 0, total: 0 };
  });

  weeklyAttendances.forEach(a => {
    if (dailyStatsMap[a.attendanceDate]) {
      dailyStatsMap[a.attendanceDate].total++;
      if (['Present', 'Late', 'Outing'].includes(a.status)) {
        dailyStatsMap[a.attendanceDate].Present++;
      } else if (a.status === 'Absent') {
        dailyStatsMap[a.attendanceDate].Absent++;
      } else if (a.status === 'Leave') {
        dailyStatsMap[a.attendanceDate].Leave++;
      }
    }
  });

  const weeklyTrend7D = past7Days.map(date => {
    const dayData = dailyStatsMap[date];
    const totalDay = dayData.total;
    const [y, m, d] = date.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
    
    return {
      name: dayName,
      Present: totalDay > 0 ? Math.round((dayData.Present / totalDay) * 100) : 0,
      Absent: totalDay > 0 ? Math.round((dayData.Absent / totalDay) * 100) : 0,
      Leave: totalDay > 0 ? Math.round((dayData.Leave / totalDay) * 100) : 0
    };
  });

  // Today trend check-in progress (based on actual attendance status marked at/before slot hour for targetDay)
  const targetDayAttendances = targetAttendances.filter(a => a.attendanceDate === targetDate);
  const todaySlots = ['08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '20:00'];
  const weeklyTrendToday = todaySlots.map(slot => {
    const slotHour = parseInt(slot.split(':')[0], 10);
    let slotPresent = 0;
    let slotAbsent = 0;
    let slotLeave = 0;
    let slotTotal = 0;

    targetDayAttendances.forEach(a => {
      const recordDate = new Date(a.createdAt || a.updatedAt);
      const recordHour = recordDate.getHours();
      
      if (recordHour <= slotHour) {
        slotTotal++;
        if (['Present', 'Late', 'Outing'].includes(a.status)) {
          slotPresent++;
        } else if (a.status === 'Absent') {
          slotAbsent++;
        } else if (a.status === 'Leave') {
          slotLeave++;
        }
      }
    });

    const totalDenom = slotTotal > 0 ? slotTotal : 1;
    
    return {
      name: slot,
      Present: slotTotal > 0 ? Math.round((slotPresent / totalDenom) * 100) : 0,
      Absent: slotTotal > 0 ? Math.round((slotAbsent / totalDenom) * 100) : 0,
      Leave: slotTotal > 0 ? Math.round((slotLeave / totalDenom) * 100) : 0
    };
  });

  // 30 Days trend (last 4 weeks)
  const past30Days = getPastDates(targetDate, 28);
  const attendances30D = await StudentAttendance.findAll({
    where: {
      attendanceDate: { [Op.in]: past30Days }
    }
  });

  const weekStats = [
    { name: 'W1', Present: 0, Absent: 0, Leave: 0, total: 0 },
    { name: 'W2', Present: 0, Absent: 0, Leave: 0, total: 0 },
    { name: 'W3', Present: 0, Absent: 0, Leave: 0, total: 0 },
    { name: 'W4', Present: 0, Absent: 0, Leave: 0, total: 0 }
  ];

  attendances30D.forEach(a => {
    const dayIdx = past30Days.indexOf(a.attendanceDate);
    if (dayIdx >= 0) {
      const weekIdx = Math.floor(dayIdx / 7);
      if (weekIdx >= 0 && weekIdx < 4) {
        weekStats[weekIdx].total++;
        if (['Present', 'Late', 'Outing'].includes(a.status)) {
          weekStats[weekIdx].Present++;
        } else if (a.status === 'Absent') {
          weekStats[weekIdx].Absent++;
        } else if (a.status === 'Leave') {
          weekStats[weekIdx].Leave++;
        }
      }
    }
  });

  const weeklyTrend30D = weekStats.map(w => {
    const totalW = w.total;
    return {
      name: w.name,
      Present: totalW > 0 ? Math.round((w.Present / totalW) * 100) : 0,
      Absent: totalW > 0 ? Math.round((w.Absent / totalW) * 100) : 0,
      Leave: totalW > 0 ? Math.round((w.Leave / totalW) * 100) : 0
    };
  });

  // 8. Students requiring attention (rates < 75%)
  const allHistory = await StudentAttendance.findAll();
  const studentHistoryMap = {};
  allHistory.forEach(a => {
    if (!studentHistoryMap[a.studentId]) {
      studentHistoryMap[a.studentId] = { total: 0, present: 0 };
    }
    studentHistoryMap[a.studentId].total++;
    if (['Present', 'Late', 'Outing'].includes(a.status)) {
      studentHistoryMap[a.studentId].present++;
    }
  });

  const attentionStudents = [];
  students.forEach(s => {
    const history = studentHistoryMap[s.id];
    if (history && history.total > 2) {
      const rateVal = Math.round((history.present / history.total) * 100);
      if (rateVal < 75) {
        attentionStudents.push({
          name: `${s.firstName} ${s.lastName}`,
          issue: 'Attendance Below 75%',
          rate: rateVal
        });
      }
    }
  });

  // 9. Monthly rates for this year
  const targetYear = new Date(targetDate).getFullYear();
  const monthlyRates = [];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  
  for (let m = 0; m < 12; m++) {
    const monthStr = String(m + 1).padStart(2, '0');
    const monthAttendances = allHistory.filter(a => 
      a.attendanceDate.startsWith(`${targetYear}-${monthStr}`)
    );
    
    if (monthAttendances.length > 0) {
      let mPresent = 0;
      monthAttendances.forEach(a => {
        if (['Present', 'Late', 'Outing'].includes(a.status)) mPresent++;
      });
      monthlyRates.push({
        name: monthNames[m],
        rate: Math.round((mPresent / monthAttendances.length) * 100)
      });
    } else {
      monthlyRates.push({
        name: monthNames[m],
        rate: 0
      });
    }
  }

  // 10. Recent activity
  const sortedAttendances = [...targetAttendances].sort((a, b) => 
    new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt)
  ).slice(0, 10);

  const studentMap = {};
  students.forEach(s => {
    studentMap[s.id] = `${s.firstName} ${s.lastName}`;
  });

  const recentActivities = sortedAttendances.map(a => {
    const dateObj = new Date(a.updatedAt || a.createdAt);
    const timeStr = dateObj.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit'
    });
    
    let displayTime = timeStr;
    if (range !== 'Today') {
      const dateStr = dateObj.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric'
      });
      displayTime = `${dateStr}, ${timeStr}`;
    }

    return {
      time: displayTime,
      name: studentMap[a.studentId] || 'Unknown Student',
      status: a.status
    };
  });

  res.json({
    data: {
      stats: {
        total,
        totalSlots,
        present,
        absent,
        leave,
        outing,
        late,
        pending,
        rate
      },
      weeklyTrend: {
        '7D': weeklyTrend7D,
        '30D': weeklyTrend30D,
        'Today': weeklyTrendToday
      },
      courseAttendance,
      yearAttendance,
      blockAttendance,
      attentionStudents,
      monthlyRates,
      recentActivities
    }
  });
});

export const deleteStudent = asyncHandler(async (req, res) => {
  const student = await Student.findByPk(req.params.id);
  if (!student) return res.status(404).json({ message: 'Student not found.' });

  await sequelize.transaction(async (transaction) => {
    // 1. Get active bed allocations to update room capacity if needed
    const activeAlloc = await BedAllocation.findOne({
      where: { studentId: student.id, status: 'active' },
      transaction
    });

    if (activeAlloc) {
      const room = await Room.findByPk(activeAlloc.roomId, { transaction });
      if (room) {
        const occupiedBeds = await BedAllocation.count({
          where: { roomId: room.id, status: 'active', id: { [Op.ne]: activeAlloc.id } },
          transaction
        });
        
        const nextStatus = occupiedBeds === 0 ? 'Available' : 'Occupied';
        await room.update({ status: nextStatus }, { transaction });
      }
      
      await activeAlloc.update({ status: 'vacated', vacatedAt: new Date() }, { transaction });
    }

    // 2. Delete linked User account
    if (student.userId) {
      await User.destroy({ where: { id: student.userId }, transaction });
    }

    // 3. Delete Student
    await student.destroy({ transaction });
  });

  res.json({ message: 'Student and linked login credentials deleted successfully.' });
});

// ── Update student ────────────────────────────────────────────────────────────

export const updateStudent = asyncHandler(async (req, res) => {
  const student = await Student.findByPk(req.params.id);
  if (!student) return res.status(404).json({ message: 'Student not found.' });

  const { registrationNumber, email, totalBillable } = req.body;

  if (email && email.trim().toLowerCase() !== student.email) {
    const existingEmail = await Student.findOne({
      where: { email: email.trim().toLowerCase() }
    });
    if (existingEmail) {
      return res.status(400).json({ message: 'Email is already in use by another student.' });
    }
  }

  if (registrationNumber && registrationNumber !== student.registrationNumber) {
    const existingReg = await Student.findOne({
      where: { registrationNumber }
    });
    if (existingReg) {
      return res.status(400).json({ message: 'Registration number is already in use.' });
    }
  }

  // Validate totalBillable if it's being changed
  if (totalBillable !== undefined && totalBillable !== null && totalBillable !== '') {
    const newBillable = parseFloat(totalBillable);
    
    // Validate it's a valid number
    if (isNaN(newBillable)) {
      return res.status(400).json({ message: 'Total billable must be a valid number.' });
    }
    
    // Validate it's not negative
    if (newBillable < 0) {
      return res.status(400).json({ message: 'Total billable cannot be negative.' });
    }

    // Get current financial summary from Finance Service
    const financialSummary = await getStudentFinancialSummary(student.id);
    const currentTotalPaid = financialSummary.totalPaid;

    // Validate new billable is not less than amount already paid
    if (newBillable < currentTotalPaid) {
      return res.status(400).json({ 
        message: `Total Billable (₹${newBillable.toLocaleString('en-IN')}) cannot be less than the amount already paid (₹${currentTotalPaid.toLocaleString('en-IN')}).` 
      });
    }
  }

  // ── Notification state — declared here so they survive outside the transaction ──
  let _notifPrevRoomNumber = null;
  let _notifIsFirstAlloc   = false;
  let _notifIsRoomChange   = false;
  let _notifNewAllocId     = null;
  let _notifAllocationData = null; // reference to allocationData for use post-tx

  await sequelize.transaction(async (transaction) => {
    // 0. Resolve normalized department/course/year fields
    const academicFields = await resolveAcademicFields(req.body);

    // 1. Update associated User email if email changed
    if (email && email.trim().toLowerCase() !== student.email && student.userId) {
      const user = await User.findByPk(student.userId, { transaction });
      if (user) {
        await user.update({ email: email.trim().toLowerCase() }, { transaction });
      }
    }

    // 2. Update student details (attendance status is managed exclusively by Rector)
    const studentUpdateData = { ...req.body, ...academicFields };
    delete studentUpdateData.status;
    await student.update(studentUpdateData, { transaction });

    // 3. Update allocation details if provided
    const allocationData = req.body.allocation;
    _notifAllocationData = allocationData; // expose to post-tx notification block
    if (allocationData && allocationData.roomNumber && allocationData.bedNumber) {
      // Find current active allocation
      const activeAlloc = await BedAllocation.findOne({
        where: { studentId: student.id, status: 'active' },
        include: [{ model: Room, as: 'room' }],
        transaction
      });

      const newRoomNumber = String(allocationData.roomNumber || '').trim().toUpperCase();
      const newBedNumber = String(allocationData.bedNumber || '').trim();

      const isSameAllocation = activeAlloc && 
        activeAlloc.room?.number === newRoomNumber && 
        activeAlloc.bedNumber === newBedNumber;

      if (!isSameAllocation) {
        // Vacate current allocation if exists
        if (activeAlloc) {
          const oldRoom = await Room.findByPk(activeAlloc.roomId, { transaction, lock: transaction.LOCK.UPDATE });
          if (oldRoom) {
            const occupiedBeds = await BedAllocation.count({
              where: { roomId: oldRoom.id, status: 'active', id: { [Op.ne]: activeAlloc.id } },
              transaction
            });
            const nextStatus = occupiedBeds === 0 ? 'Available' : 'Occupied';
            await oldRoom.update({ status: nextStatus }, { transaction });
          }
          await activeAlloc.update({ status: 'transferred', vacatedAt: new Date() }, { transaction });
        }

        // ── Capture notification context ──────────────────────────────────
        _notifPrevRoomNumber = activeAlloc?.room?.number || null;
        _notifIsFirstAlloc   = !activeAlloc;
        _notifIsRoomChange   = !!activeAlloc && activeAlloc.room?.number !== newRoomNumber;
        // ── End capture ───────────────────────────────────────────────────────

        // Allocate new room/bed
        const room = await Room.findOne({ where: { number: newRoomNumber }, transaction, lock: transaction.LOCK.UPDATE });
        if (!room) throw Object.assign(new Error('Selected room was not found in the database.'), { status: 404 });
        const isMaintenance = room.status === 'Maintenance' || room.operationalStatus === 'Maintenance';
        if (isMaintenance) throw Object.assign(new Error('Maintenance rooms cannot receive allocations.'), { status: 409 });

        const occupiedBeds = await BedAllocation.count({ where: { roomId: room.id, status: 'active' }, transaction });
        if (occupiedBeds >= room.capacity) throw Object.assign(new Error('Selected room is already full.'), { status: 409 });

        const occupiedBed = await BedAllocation.findOne({
          where: { roomId: room.id, bedNumber: newBedNumber, status: 'active' },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (occupiedBed) throw Object.assign(new Error('Selected bed is already allocated.'), { status: 409 });

        const newAlloc = await BedAllocation.create({
          studentId: student.id,
          roomId: room.id,
          bedNumber: newBedNumber,
          allocatedAt: allocationData.allocatedAt || new Date(),
        }, { transaction });
        _notifNewAllocId = newAlloc.id;

        await room.update({
          status: occupiedBeds + 1 >= room.capacity ? 'Full' : 'Occupied',
        }, { transaction });
      }
    }
  });

  // ── Hostel Notifications (fire AFTER transaction commits) ─────────────────
  // Wrapped in try/catch — notification failures must never break allocation.
  if (_notifNewAllocId && (_notifIsFirstAlloc || _notifIsRoomChange)) {
    try {
      // Use the already-fetched student object — req.params.id is not aliased as 'id'
      const notifStudent = await Student.findByPk(student.id, {
        attributes: ['id', 'userId', 'firstName', 'lastName'],
      });

      if (notifStudent?.userId) {
        const rawReason   = _notifAllocationData?.transferReason;
        const validReason = VALID_TRANSFER_REASONS.includes(rawReason) ? rawReason : null;
        const newRoomNum  = String(_notifAllocationData?.roomNumber || '').trim().toUpperCase();

        if (_notifIsFirstAlloc) {
          // Initial allocation
          await createNotification({
            recipientId:   notifStudent.userId,
            type:          'room_allocated',
            title:         'Room Allocated',
            message:       `You have been allocated Room ${newRoomNum}, Bed ${_notifAllocationData?.bedNumber}.`,
            referenceId:   _notifNewAllocId,
            referenceType: 'BedAllocation',
            eventKey:      `room_allocated_${_notifNewAllocId}`,
          });
        } else if (_notifIsRoomChange) {
          // Room transfer
          let reasonPhrase = '';
          if (validReason === 'Maintenance') {
            reasonPhrase = ' because your previous room requires maintenance';
          } else if (validReason === 'Reserved') {
            reasonPhrase = ' because your previous room is required for a reservation';
          }

          await createNotification({
            recipientId:   notifStudent.userId,
            type:          'room_changed',
            title:         'Room Changed',
            message:       `Your room has been changed from Room ${_notifPrevRoomNumber} to Room ${newRoomNum}${reasonPhrase}.`,
            referenceId:   _notifNewAllocId,
            referenceType: 'BedAllocation',
            eventKey:      `room_changed_${notifStudent.id}_${_notifNewAllocId}`,
          });
        }
      }
    } catch (notifError) {
      console.error('[Notification] hostel notification failed:', notifError.message);
    }
  }
  // ── End Hostel Notifications ──────────────────────────────────────────────

  res.json({ message: 'Student details updated successfully.', data: student });
});

export const createPaymentOrder = asyncHandler(async (req, res) => {
  const student = await Student.findByPk(req.params.id);
  if (!student) return res.status(404).json({ message: 'Student not found.' });

  // Get current financial summary from Finance Service
  const summary = await getStudentFinancialSummary(req.params.id);
  
  // Reject if no balance due
  if (summary.balanceDue <= 0) {
    return res.status(400).json({ 
      message: 'No outstanding balance. All fees have been paid.',
      summary 
    });
  }

  const { amount } = req.body;
  
  // Validate amount is provided and is a valid number
  if (!amount || isNaN(Number(amount))) {
    return res.status(400).json({ message: 'Valid amount is required.' });
  }

  const requestedAmount = Number(amount);

  // Validate amount > 0
  if (requestedAmount <= 0) {
    return res.status(400).json({ 
      message: 'Payment amount must be greater than zero.',
      balanceDue: summary.balanceDue
    });
  }

  // Validate amount <= balanceDue
  if (requestedAmount > summary.balanceDue) {
    return res.status(400).json({ 
      message: `Payment amount (₹${requestedAmount}) cannot exceed balance due (₹${summary.balanceDue}).`,
      balanceDue: summary.balanceDue
    });
  }

  // Use the requested amount directly (no Full/50% calculation)
  const paymentAmount = requestedAmount;

  const authHeader = 'Basic ' + Buffer.from(`${env.razorpay.key}:${env.razorpay.secret}`).toString('base64');
  try {
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader,
      },
      body: JSON.stringify({
        amount: Math.round(paymentAmount * 100), // convert to paisa
        currency: 'INR',
        receipt: `rcpt_${student.id.slice(0, 8)}_${Date.now()}`,
      }),
    });

    const order = await response.json();
    if (!response.ok) {
      throw new Error(order.error?.description || 'Razorpay order creation failed.');
    }

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      key: env.razorpay.key,
    });
  } catch (error) {
    console.error('Razorpay order creation error:', error);
    res.status(500).json({ message: error.message || 'Failed to create payment order.' });
  }
});

export const verifyPayment = asyncHandler(async (req, res) => {
  const student = await Student.findByPk(req.params.id);
  if (!student) return res.status(404).json({ message: 'Student not found.' });

  const { razorpay_payment_id, razorpay_order_id, razorpay_signature, amount } = req.body;
  
  // 1. Validate required Razorpay fields
  if (!razorpay_payment_id || !razorpay_order_id || !razorpay_signature) {
    return res.status(400).json({ message: 'Razorpay payment ID, order ID, and signature are required.' });
  }

  // 2. Verify Razorpay signature
  const crypto = await import('crypto');
  const shasum = crypto.createHmac('sha256', env.razorpay.secret);
  shasum.update(`${razorpay_order_id}|${razorpay_payment_id}`);
  const digest = shasum.digest('hex');

  if (digest !== razorpay_signature) {
    return res.status(400).json({ message: 'Payment verification failed: Invalid signature.' });
  }

  // 3. Check for duplicate payment (prevent same payment_id from being recorded twice)
  const existingPayment = await Payment.findOne({
    where: {
      transactionId: razorpay_payment_id,
      status: 'Success'
    }
  });

  if (existingPayment) {
    // Payment already processed - return success but don't create duplicate
    const summary = await getStudentFinancialSummary(req.params.id);
    return res.status(200).json({ 
      message: 'Payment already processed successfully.',
      alreadyProcessed: true,
      data: {
        payment: existingPayment,
        financialSummary: summary
      }
    });
  }

  // 4. Fetch Razorpay payment details to verify payment-to-order relationship
  const authHeader = 'Basic ' + Buffer.from(`${env.razorpay.key}:${env.razorpay.secret}`).toString('base64');
  let razorpayPayment;
  
  try {
    const paymentResponse = await fetch(`https://api.razorpay.com/v1/payments/${razorpay_payment_id}`, {
      method: 'GET',
      headers: {
        'Authorization': authHeader,
      },
    });

    if (!paymentResponse.ok) {
      throw new Error('Failed to fetch Razorpay payment details');
    }

    razorpayPayment = await paymentResponse.json();
  } catch (error) {
    console.error('Razorpay payment fetch error:', error);
    return res.status(500).json({ message: 'Failed to verify payment details with Razorpay.' });
  }

  // 5. Verify payment belongs to the order
  if (razorpayPayment.order_id !== razorpay_order_id) {
    return res.status(400).json({ 
      message: 'Payment does not belong to the specified order. Verification failed.',
    });
  }

  // 6. Verify payment status is captured
  if (razorpayPayment.status !== 'captured') {
    return res.status(400).json({ 
      message: `Payment status is '${razorpayPayment.status}'. Only captured payments are allowed.`,
    });
  }

  // 7. Verify payment amount (Razorpay stores amount in paise, convert to rupees)
  const razorpayAmountInRupees = razorpayPayment.amount / 100;
  const requestedAmount = Number(amount);

  if (Math.abs(razorpayAmountInRupees - requestedAmount) > 0.01) {
    return res.status(400).json({ 
      message: 'Payment amount mismatch. Payment verification failed.',
    });
  }

  // 8. Get current balance due from Finance Service
  const summary = await getStudentFinancialSummary(req.params.id);

  // 9. Validate payment amount against balance due
  if (requestedAmount <= 0) {
    return res.status(400).json({ 
      message: 'Invalid payment amount.',
      balanceDue: summary.balanceDue
    });
  }

  if (summary.balanceDue <= 0) {
    return res.status(400).json({ 
      message: 'No outstanding balance. All fees have been paid.',
      financialSummary: summary
    });
  }

  if (requestedAmount > summary.balanceDue) {
    return res.status(400).json({ 
      message: `Payment amount (₹${requestedAmount}) exceeds balance due (₹${summary.balanceDue}).`,
      balanceDue: summary.balanceDue
    });
  }

  // 10. Create Payment record in transaction
  const result = await sequelize.transaction(async (transaction) => {
    const receiptNo = `REC${String(Date.now()).slice(-6)}`;
    
    const payment = await Payment.create({
      studentId: student.id,
      receiptNo,
      amount: requestedAmount,
      paymentMode: 'Razorpay',
      status: 'Success',
      transactionId: razorpay_payment_id,
      paymentDate: new Date(),
    }, { transaction });

    return { payment };
  });

  // 11. Get updated financial summary after payment
  const updatedSummary = await getStudentFinancialSummary(req.params.id);

  // ── Notifications ───────────────────────────────────────────────────────────
  try {
    const paymentId = result.payment.id;
    const amountFormatted = `₹${requestedAmount.toLocaleString('en-IN')}`;
    const receiptNo = result.payment.receiptNo;

    // 1. Notify student — Razorpay payment success
    if (student.userId) {
      await createNotification({
        recipientId: student.userId,
        type: 'payment_success',
        title: `Razorpay Payment Successful — ${amountFormatted}`,
        message: `Your online payment of ${amountFormatted} via Razorpay was successful. Transaction ID: ${razorpay_payment_id}. Receipt: ${receiptNo}.`,
        referenceId: paymentId,
        referenceType: 'Payment',
        eventKey: `payment_success_${razorpay_payment_id}`,
      });

      // 2. Notify student — receipt generated
      await createNotification({
        recipientId: student.userId,
        type: 'receipt_generated',
        title: 'Payment Receipt Generated',
        message: `Your payment receipt (${receiptNo}) for ${amountFormatted} via Razorpay is now available.`,
        referenceId: paymentId,
        referenceType: 'Payment',
        eventKey: `receipt_generated_${paymentId}`,
      });

      // 3. Fee due reminder if balance still remains
      if (updatedSummary.balanceDue > 0) {
        const balanceFormatted = `₹${updatedSummary.balanceDue.toLocaleString('en-IN')}`;
        await createNotification({
          recipientId: student.userId,
          type: 'fee_due_reminder',
          title: 'Outstanding Fee Balance',
          message: `Your remaining hostel fee balance is ${balanceFormatted}. Please pay at the earliest.`,
          referenceId: student.id,
          referenceType: 'Student',
          eventKey: `fee_due_after_payment_${paymentId}`,
        });
      }
    }

    // 4. Notify all admins — Razorpay payment received
    const adminIds = await getActiveUserIdsByRoles(['admin']);
    if (adminIds.length > 0) {
      await createNotificationsForRecipients(adminIds, {
        type: 'payment_success',
        title: `Online Payment Received — ${student.firstName} ${student.lastName}`,
        message: `Razorpay payment of ${amountFormatted} received from student ${student.registrationNumber} (${student.firstName} ${student.lastName}). Transaction ID: ${razorpay_payment_id}.`,
        referenceId: paymentId,
        referenceType: 'Payment',
        eventKey: `payment_success_admin_${razorpay_payment_id}`,
      });

      // 5. Fee overdue alert to admins if balance still > 0
      if (updatedSummary.balanceDue > 0) {
        const balanceFormatted = `₹${updatedSummary.balanceDue.toLocaleString('en-IN')}`;
        await createNotificationsForRecipients(adminIds, {
          type: 'fee_overdue',
          title: `Outstanding Balance — ${student.firstName} ${student.lastName}`,
          message: `Student ${student.registrationNumber} still has an outstanding balance of ${balanceFormatted} after the latest Razorpay payment.`,
          referenceId: student.id,
          referenceType: 'Student',
          eventKey: `fee_overdue_admin_after_${paymentId}`,
        });
      }
    }
  } catch (notifError) {
    // Notifications must never break payment verification
    console.error('[Notification] Failed to send payment_success notifications:', notifError.message);
  }
  // ── End Notifications ───────────────────────────────────────────────────────

  res.json({ 
    message: 'Payment verified and recorded successfully.', 
    data: {
      payment: result.payment,
      financialSummary: updatedSummary
    }
  });
});

export const getFinanceAnalytics = asyncHandler(async (req, res) => {
  const targetDateStr = req.query.date || new Date().toISOString().slice(0, 10);
  const targetYear = new Date(targetDateStr).getFullYear() || new Date().getFullYear();

  // 1. Fetch all students with active allocations and payments (bulk query - no N+1)
  const students = await Student.findAll({
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['role'],
        where: { role: 'student' }
      },
      {
        model: BedAllocation,
        as: 'allocations',
        where: { status: 'active' },
        required: false,
        include: [{
          model: Room,
          as: 'room',
          include: [{
            model: Floor,
            as: 'floor',
            include: [{
              model: HostelBlock,
              as: 'block'
            }]
          }]
        }]
      },
      {
        model: Payment,
        as: 'payments',
        required: false
      }
    ]
  });

  // Fetch all successful payments for monthly collection tracking
  const allPayments = await Payment.findAll({
    where: { status: 'Success' },
    order: [['createdAt', 'ASC']]
  });

  // 2. Compute KPI summary stats using Finance Service logic
  let totalRevenue = 0;
  let totalCollected = 0;
  let totalPending = 0;
  let paidCount = 0;
  let partialCount = 0;
  let pendingCount = 0;
  let paidAmount = 0;
  let partialAmount = 0;
  let pendingAmountSum = 0;

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthlyRevenue = Array(12).fill(0);
  const monthlyCollected = Array(12).fill(0);
  const monthlyPending = Array(12).fill(0);

  const courseMap = {};
  const blockMap = {};
  const pendingStudentsList = [];

  students.forEach((s) => {
    // Use Finance Service logic: totalBillable + successful Payment records
    const totalBillable = parseFloat(s.totalBillable || 0);
    
    // Calculate totalPaid from successful payments only (Finance Service logic)
    const successfulPayments = (s.payments || []).filter(
      payment => payment.status === 'Success'
    );
    const totalPaid = successfulPayments.reduce(
      (sum, payment) => sum + parseFloat(payment.amount || 0),
      0
    );

    // Calculate balanceDue (Finance Service logic)
    const balanceDue = Math.max(0, totalBillable - totalPaid);

    // Determine paymentStatus (Finance Service logic)
    let paymentStatus;
    if (totalPaid === 0) {
      paymentStatus = 'Pending';
    } else if (balanceDue === 0) {
      paymentStatus = 'Paid';
    } else {
      paymentStatus = 'Partial';
    }

    totalRevenue += totalBillable;
    totalCollected += totalPaid;
    totalPending += balanceDue;

    // Payment distribution
    if (paymentStatus === 'Paid') {
      paidCount++;
      paidAmount += totalPaid;
    } else if (paymentStatus === 'Partial') {
      partialCount++;
      partialAmount += totalPaid;
      pendingAmountSum += balanceDue;
    } else {
      // Pending
      pendingCount++;
      pendingAmountSum += balanceDue;
    }

    // Top pending list
    if (balanceDue > 0) {
      const activeAlloc = (s.allocations || [])[0];
      const roomNum = activeAlloc?.room?.number || '—';
      pendingStudentsList.push({
        name: `${s.firstName} ${s.lastName}`,
        room: roomNum,
        amount: balanceDue,
        dueDate: s.admissionDate || `${targetYear}-09-30`,
        status: paymentStatus
      });
    }

    // Course collection
    const courseName = s.course || 'Unknown';
    if (!courseMap[courseName]) {
      courseMap[courseName] = { course: courseName, Collected: 0, Revenue: 0 };
    }
    courseMap[courseName].Collected += totalPaid;
    courseMap[courseName].Revenue += totalBillable;

    // Block breakdown
    const activeAlloc = (s.allocations || [])[0];
    const blockName = activeAlloc?.room?.floor?.block?.name || 'Unassigned';
    if (!blockMap[blockName]) {
      blockMap[blockName] = { block: blockName, total: 0, paid: 0, partial: 0, pending: 0 };
    }
    blockMap[blockName].total++;
    if (paymentStatus === 'Paid') {
      blockMap[blockName].paid++;
    } else if (paymentStatus === 'Partial') {
      blockMap[blockName].partial++;
    } else {
      blockMap[blockName].pending++;
    }

    // Monthly revenue mapping (based on admission date)
    const createdDate = new Date(s.admissionDate || s.createdAt);
    if (createdDate.getFullYear() === targetYear) {
      const m = createdDate.getMonth();
      monthlyRevenue[m] += totalBillable;
      monthlyPending[m] += balanceDue;
    }
  });

  // Monthly collected from payments (based on payment date)
  allPayments.forEach((p) => {
    const payDate = new Date(p.createdAt);
    if (payDate.getFullYear() === targetYear) {
      const m = payDate.getMonth();
      monthlyCollected[m] += Number(p.amount || 0);
    }
  });

  const totalMonthlyCollectedSum = monthlyCollected.reduce((a, b) => a + b, 0);
  if (totalMonthlyCollectedSum === 0 && totalCollected > 0) {
    const currentMonthIdx = new Date().getMonth();
    monthlyCollected[currentMonthIdx] = totalCollected;
  }

  // Monthly Trend Data
  const annualTrendData = monthNames.map((name, idx) => ({
    name,
    revenue: monthlyCollected[idx] > 0 ? monthlyCollected[idx] : monthlyRevenue[idx]
  }));

  // Collection vs Pending by Month
  const collectionVsPendingData = monthNames.map((name, idx) => ({
    name,
    Collected: monthlyCollected[idx],
    Pending: monthlyPending[idx]
  }));

  // Payment Distribution Data
  const totalStudents = students.length || 1;
  const paymentDistributionData = [
    {
      name: 'Paid',
      value: paidAmount,
      percentage: Math.round((paidCount / totalStudents) * 100),
      color: '#16A34A'
    },
    {
      name: 'Partial',
      value: partialAmount,
      percentage: Math.round((partialCount / totalStudents) * 100),
      color: '#F59E0B'
    },
    {
      name: 'Pending',
      value: pendingAmountSum,
      percentage: Math.round((pendingCount / totalStudents) * 100),
      color: '#DC2626'
    }
  ];

  // Course Collection Data
  const courseCollectionData = Object.values(courseMap);

  // Block Outstanding Data
  const blockOutstandingData = Object.values(blockMap).map((b) => ({
    block: b.block,
    Paid: b.total > 0 ? Math.round((b.paid / b.total) * 100) : 0,
    Partial: b.total > 0 ? Math.round((b.partial / b.total) * 100) : 0,
    Pending: b.total > 0 ? Math.round((b.pending / b.total) * 100) : 0
  }));

  // Top Pending Students
  const topPendingStudents = pendingStudentsList
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 10);

  // Quick Insights
  let maxMonthIdx = 0;
  monthlyRevenue.forEach((rev, i) => {
    if (rev > monthlyRevenue[maxMonthIdx]) maxMonthIdx = i;
  });
  const maxMonthName = monthNames[maxMonthIdx];
  const maxMonthRev = monthlyRevenue[maxMonthIdx];

  let minMonthIdx = 0;
  let minMonthVal = Infinity;
  monthlyCollected.forEach((col, i) => {
    if (col < minMonthVal) {
      minMonthVal = col;
      minMonthIdx = i;
    }
  });

  let mostPendingBlockName = 'None';
  let maxBlockPending = 0;
  Object.values(blockMap).forEach((b) => {
    if (b.pending > maxBlockPending) {
      maxBlockPending = b.pending;
      mostPendingBlockName = b.block;
    }
  });

  let bestDept = '—';
  let bestDeptRate = 0;
  Object.values(courseMap).forEach((c) => {
    const rate = c.Revenue > 0 ? Math.round((c.Collected / c.Revenue) * 100) : 0;
    if (rate >= bestDeptRate) {
      bestDeptRate = rate;
      bestDept = c.course;
    }
  });

  let pendingDept = '—';
  let maxDeptPending = 0;
  Object.values(courseMap).forEach((c) => {
    const pendingVal = Math.max(0, c.Revenue - c.Collected);
    if (pendingVal >= maxDeptPending) {
      maxDeptPending = pendingVal;
      pendingDept = c.course;
    }
  });

  const collectionRate = totalRevenue > 0 ? Math.round((totalCollected / totalRevenue) * 100) : 0;

  const quickInsights = [
    {
      title: 'Highest Revenue Month',
      value: maxMonthRev > 0 ? `${maxMonthName} (₹${(maxMonthRev / 100000).toFixed(2)}L)` : `${maxMonthName} (₹0)`,
      desc: 'Based on student fee enrollments',
      color: '#16A34A',
      bg: 'rgba(22, 163, 74, 0.1)'
    },
    {
      title: 'Lowest Collection Month',
      value: `${monthNames[minMonthIdx]} (${minMonthVal === Infinity || minMonthVal === 0 ? '0%' : '₹' + minMonthVal.toLocaleString('en-IN')})`,
      desc: 'Period with lowest collections',
      color: '#DC2626',
      bg: 'rgba(220, 38, 38, 0.1)'
    },
    {
      title: 'Most Pending Block',
      value: mostPendingBlockName,
      desc: maxBlockPending > 0 ? `${maxBlockPending} student(s) with dues` : 'No outstanding block dues',
      color: '#F59E0B',
      bg: 'rgba(245, 158, 11, 0.1)'
    },
    {
      title: 'Best Paying Department',
      value: bestDept,
      desc: `${bestDeptRate}% overall collection rate`,
      color: '#4F46E5',
      bg: 'rgba(79, 70, 229, 0.1)'
    },
    {
      title: 'Highest Pending Department',
      value: pendingDept,
      desc: maxDeptPending > 0 ? `₹${maxDeptPending.toLocaleString('en-IN')} outstanding` : 'No outstanding fees',
      color: '#EA580C',
      bg: 'rgba(234, 88, 12, 0.1)'
    }
  ];

  res.json({
    data: {
      stats: {
        totalRevenue,
        totalCollected,
        totalPending,
        collectionRate
      },
      annualTrendData,
      paymentDistributionData,
      collectionVsPendingData,
      courseCollectionData,
      blockOutstandingData,
      topPendingStudents,
      quickInsights
    }
  });
});
