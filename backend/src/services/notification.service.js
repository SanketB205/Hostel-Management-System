import { Op } from 'sequelize';
import { Notification, User } from '../models/index.js';

/**
 * Fetch active User IDs matching any of the given roles.
 */
export async function getActiveUserIdsByRoles(roles, { transaction, excludeUserIds = [] } = {}) {
  const roleList = Array.isArray(roles) ? roles : [roles];
  const where = {
    role: { [Op.in]: roleList },
    isActive: true,
  };

  if (excludeUserIds.length > 0) {
    where.id = { [Op.notIn]: excludeUserIds };
  }

  const users = await User.findAll({
    where,
    attributes: ['id'],
    transaction,
  });

  return users.map((u) => u.id);
}

/**
 * Create a single persistent notification for a recipient.
 * If eventKey is provided and already exists for this recipient, skips creating a duplicate.
 */
export async function createNotification(
  {
    recipientId,
    title,
    message,
    type,
    referenceId = null,
    referenceType = null,
    eventKey = null,
  },
  { transaction } = {}
) {
  if (!recipientId) return null;

  if (eventKey) {
    const existing = await Notification.findOne({
      where: { recipientId, eventKey },
      attributes: ['id'],
      transaction,
    });
    if (existing) return existing;
  }

  return Notification.create(
    {
      recipientId,
      title,
      message,
      type,
      referenceId,
      referenceType,
      eventKey,
      isRead: false,
    },
    { transaction }
  );
}

/**
 * Create persistent notifications for multiple recipients (one row per recipient).
 * Automatically deduplicates recipient IDs and prevents duplicate eventKeys per recipient.
 */
export async function createNotificationsForRecipients(
  recipientIds,
  {
    title,
    message,
    type,
    referenceId = null,
    referenceType = null,
    eventKey = null,
  },
  { transaction } = {}
) {
  const uniqueRecipientIds = [...new Set((recipientIds || []).filter(Boolean))];
  if (uniqueRecipientIds.length === 0) return [];

  let targetRecipientIds = uniqueRecipientIds;

  if (eventKey) {
    const existing = await Notification.findAll({
      where: {
        recipientId: { [Op.in]: uniqueRecipientIds },
        eventKey,
      },
      attributes: ['recipientId'],
      transaction,
    });
    const alreadyNotified = new Set(existing.map((n) => n.recipientId));
    targetRecipientIds = uniqueRecipientIds.filter((id) => !alreadyNotified.has(id));
  }

  if (targetRecipientIds.length === 0) return [];

  const rows = targetRecipientIds.map((recipientId) => ({
    recipientId,
    title,
    message,
    type,
    referenceId,
    referenceType,
    eventKey,
    isRead: false,
  }));

  return Notification.bulkCreate(rows, { transaction });
}

/**
 * List notifications belonging to the authenticated user along with unread count.
 */
export async function getUserNotifications(userId, { limit = 30, offset = 0, unreadOnly = false } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const where = { recipientId: userId };
  if (unreadOnly) {
    where.isRead = false;
  }

  const [notifications, unreadCount, total] = await Promise.all([
    Notification.findAll({
      where,
      order: [['createdAt', 'DESC']],
      limit: safeLimit,
      offset: safeOffset,
    }),
    Notification.count({
      where: { recipientId: userId, isRead: false },
    }),
    Notification.count({
      where: { recipientId: userId },
    }),
  ]);

  return { notifications, unreadCount, total };
}

/**
 * Return the unread notification count for the authenticated user.
 */
export async function getUnreadCount(userId) {
  return Notification.count({
    where: { recipientId: userId, isRead: false },
  });
}

/**
 * Mark a single notification as read after validating ownership.
 */
export async function markAsRead(notificationId, userId) {
  const notification = await Notification.findByPk(notificationId);
  if (!notification) {
    const err = new Error('Notification not found.');
    err.status = 404;
    throw err;
  }

  if (notification.recipientId !== userId) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }

  if (!notification.isRead) {
    await notification.update({ isRead: true });
  }

  return notification;
}

/**
 * Mark all unread notifications for the authenticated user as read.
 */
export async function markAllAsRead(userId) {
  const [updatedCount] = await Notification.update(
    { isRead: true },
    { where: { recipientId: userId, isRead: false } }
  );
  return updatedCount;
}
