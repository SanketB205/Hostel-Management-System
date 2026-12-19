import { asyncHandler } from '../utils/asyncHandler.js';
import {
  getUnreadCount,
  getUserNotifications,
  markAllAsRead,
  markAsRead,
} from '../services/notification.service.js';

/**
 * GET /api/notifications
 * List notifications for the currently authenticated user.
 */
export const listNotifications = asyncHandler(async (req, res) => {
  const { limit, offset, unreadOnly } = req.query;
  const result = await getUserNotifications(req.user.id, {
    limit,
    offset,
    unreadOnly: unreadOnly === 'true',
  });

  res.json({
    data: result.notifications,
    unreadCount: result.unreadCount,
    total: result.total,
  });
});

/**
 * GET /api/notifications/unread-count
 * Return unread notification count for the currently authenticated user.
 */
export const getUnreadNotificationCount = asyncHandler(async (req, res) => {
  const unreadCount = await getUnreadCount(req.user.id);
  res.json({ unreadCount });
});

/**
 * PATCH /api/notifications/:id/read
 * Mark a single notification belonging to the authenticated user as read.
 */
export const markNotificationAsRead = asyncHandler(async (req, res) => {
  const notification = await markAsRead(req.params.id, req.user.id);
  const unreadCount = await getUnreadCount(req.user.id);

  res.json({
    data: notification,
    unreadCount,
  });
});

/**
 * PATCH /api/notifications/read-all
 * Mark all notifications belonging to the authenticated user as read.
 */
export const markAllNotificationsAsRead = asyncHandler(async (req, res) => {
  const updatedCount = await markAllAsRead(req.user.id);
  res.json({
    updatedCount,
    unreadCount: 0,
  });
});
