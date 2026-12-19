import { Op } from 'sequelize';
import { sequelize } from '../config/database.js';
import { Student, Payment } from '../models/index.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { getStudentFinancialSummary } from '../services/finance.service.js';
import {
  createNotification,
  createNotificationsForRecipients,
  getActiveUserIdsByRoles,
} from '../services/notification.service.js';

// ── Get student payment summary and history ───────────────────────────────────

export const getStudentPayments = asyncHandler(async (req, res) => {
  const { studentId } = req.params;

  // Verify student exists
  const student = await Student.findByPk(studentId, {
    include: [
      {
        model: Payment,
        as: 'payments',
        order: [['createdAt', 'DESC']], // Newest first
      }
    ]
  });

  if (!student) {
    return res.status(404).json({ message: 'Student not found.' });
  }

  // Calculate totals from successful payments only
  const successfulPayments = (student.payments || []).filter(p => p.status === 'Success');
  const totalPaid = successfulPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
  
  const totalBillable = parseFloat(student.totalBillable || 0);
  const balanceDue = Math.max(0, totalBillable - totalPaid);

  // Determine payment status
  let paymentStatus = 'Pending';
  if (totalPaid === 0) {
    paymentStatus = 'Pending';
  } else if (balanceDue === 0) {
    paymentStatus = 'Paid in Full';
  } else {
    paymentStatus = 'Partial';
  }

  // Map payments to frontend format
  const payments = (student.payments || []).map(p => ({
    id: p.id,
    date: p.paymentDate || p.createdAt, // Use paymentDate if available, fallback to createdAt
    amount: parseFloat(p.amount),
    mode: p.paymentMode,
    reference: p.transactionId || '',
    notes: p.notes || '',
    receivedBy: p.receivedBy || 'Admin',
    receipt: null, // For future implementation
    status: p.status,
    receiptNo: p.receiptNo,
  }));

  res.json({
    data: {
      studentId: student.id,
      totalBillable,
      totalPaid,
      balanceDue,
      paymentStatus,
      payments
    }
  });
});

// ── Create new payment ────────────────────────────────────────────────────────

export const createPayment = asyncHandler(async (req, res) => {
  const { studentId, amount, paymentMode, transactionId, paymentDate, notes, receivedBy } = req.body;

  // Validate required fields
  if (!studentId) {
    return res.status(400).json({ message: 'Student ID is required.' });
  }

  if (!amount || parseFloat(amount) <= 0) {
    return res.status(400).json({ message: 'Payment amount must be greater than zero.' });
  }

  if (!paymentMode) {
    return res.status(400).json({ message: 'Payment mode is required.' });
  }

  const result = await sequelize.transaction(async (transaction) => {
    // 1. Verify student exists
    const student = await Student.findByPk(studentId, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });

    if (!student) {
      throw Object.assign(new Error('Student not found.'), { status: 404 });
    }

    // 2. Get current financial summary from Finance Service
    // Note: We call this BEFORE the transaction lock to get accurate data
    // The transaction lock on Student ensures no concurrent payment modifications
    const financialSummary = await getStudentFinancialSummary(studentId);
    const currentBalance = financialSummary.balanceDue;

    // 3. Validate payment amount doesn't exceed balance
    const paymentAmount = parseFloat(amount);
    if (paymentAmount > currentBalance) {
      throw Object.assign(
        new Error(`Payment amount ₹${paymentAmount.toLocaleString('en-IN')} exceeds current balance due ₹${currentBalance.toLocaleString('en-IN')}.`),
        { status: 400 }
      );
    }

    // 4. Generate unique receipt number
    const timestamp = Date.now();
    const receiptNo = `${student.registrationNumber}-${timestamp}`;

    // 5. Create payment record
    const payment = await Payment.create({
      studentId,
      receiptNo,
      amount: paymentAmount,
      paymentMode: paymentMode || 'Cash',
      status: 'Success', // Manual payments are marked as successful
      transactionId: transactionId || null,
      paymentDate: paymentDate || new Date(),
      notes: notes || null,
      receivedBy: receivedBy || 'Admin',
    }, { transaction });

    return payment;
  });

  // Get updated financial summary after payment creation
  const updatedSummary = await getStudentFinancialSummary(studentId);

  // ── Notifications ───────────────────────────────────────────────────────────
  try {
    // Re-fetch student to get registrationNumber and userId
    const student = await Student.findByPk(studentId, { attributes: ['id', 'registrationNumber', 'userId', 'firstName', 'lastName'] });

    if (student) {
      const paymentId = result.id;
      const amountFormatted = `₹${parseFloat(result.amount).toLocaleString('en-IN')}`;
      const mode = result.paymentMode;

      // 1. Notify student — payment recorded
      if (student.userId) {
        await createNotification({
          recipientId: student.userId,
          type: 'payment_recorded',
          title: `Payment of ${amountFormatted} Recorded`,
          message: `Your ${mode} payment of ${amountFormatted} has been recorded. Receipt No: ${result.receiptNo}.`,
          referenceId: paymentId,
          referenceType: 'Payment',
          eventKey: `payment_recorded_${paymentId}`,
        });

        // 2. Notify student — receipt generated
        await createNotification({
          recipientId: student.userId,
          type: 'receipt_generated',
          title: 'Payment Receipt Generated',
          message: `Your payment receipt (${result.receiptNo}) for ${amountFormatted} via ${mode} is now available.`,
          referenceId: paymentId,
          referenceType: 'Payment',
          eventKey: `receipt_generated_${paymentId}`,
        });

        // 3. If balance still remains after this payment → fee due reminder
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

      // 4. Notify all admins — payment recorded
      const adminIds = await getActiveUserIdsByRoles(['admin']);
      if (adminIds.length > 0) {
        await createNotificationsForRecipients(adminIds, {
          type: 'payment_recorded',
          title: `Payment Recorded — ${student.firstName} ${student.lastName}`,
          message: `${mode} payment of ${amountFormatted} recorded for student ${student.registrationNumber} (${student.firstName} ${student.lastName}). Receipt: ${result.receiptNo}.`,
          referenceId: paymentId,
          referenceType: 'Payment',
          eventKey: `payment_recorded_admin_${paymentId}`,
        });

        // 5. Notify admins if student is overdue (balance > 0 and no prior payments)
        if (updatedSummary.balanceDue > 0 && updatedSummary.totalPaid <= parseFloat(result.amount)) {
          // This was their first payment but balance still remains → fee overdue for admin
          const balanceFormatted = `₹${updatedSummary.balanceDue.toLocaleString('en-IN')}`;
          await createNotificationsForRecipients(adminIds, {
            type: 'fee_overdue',
            title: `Outstanding Balance — ${student.firstName} ${student.lastName}`,
            message: `Student ${student.registrationNumber} still has an outstanding balance of ${balanceFormatted} after the latest payment.`,
            referenceId: student.id,
            referenceType: 'Student',
            eventKey: `fee_overdue_admin_after_${paymentId}`,
          });
        }
      }
    }
  } catch (notifError) {
    // Notifications must never break payment recording
    console.error('[Notification] Failed to send payment_recorded notifications:', notifError.message);
  }
  // ── End Notifications ───────────────────────────────────────────────────────

  // Return created payment with updated financial summary
  res.status(201).json({
    message: 'Payment recorded successfully.',
    data: {
      id: result.id,
      date: result.paymentDate || result.createdAt,
      amount: parseFloat(result.amount),
      mode: result.paymentMode,
      reference: result.transactionId || '',
      notes: result.notes || '',
      receivedBy: result.receivedBy || 'Admin',
      receipt: null,
      status: result.status,
      receiptNo: result.receiptNo,
    },
    // Include updated financial summary for frontend
    summary: {
      totalBillable: updatedSummary.totalBillable,
      totalPaid: updatedSummary.totalPaid,
      balanceDue: updatedSummary.balanceDue,
      paymentStatus: updatedSummary.paymentStatus,
    }
  });
});

// ── Delete payment (Admin only) ───────────────────────────────────────────────

export const deletePayment = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const result = await sequelize.transaction(async (transaction) => {
    const payment = await Payment.findByPk(id, { transaction });

    if (!payment) {
      throw Object.assign(new Error('Payment record not found.'), { status: 404 });
    }

    await payment.destroy({ transaction });
    return payment;
  });

  res.json({
    message: 'Payment record deleted successfully.',
    data: { id: result.id }
  });
});
