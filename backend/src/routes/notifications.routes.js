import { Router } from 'express';
import {
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from '../controllers/notifications.controller.js';
import { authenticate } from '../middleware/authenticate.js';

export const notificationsRouter = Router();

// All notification routes require JWT authentication
notificationsRouter.use(authenticate);

notificationsRouter.get('/', listNotifications);
notificationsRouter.get('/unread-count', getUnreadNotificationCount);
notificationsRouter.patch('/read-all', markAllNotificationsAsRead);
notificationsRouter.patch('/:id/read', markNotificationAsRead);
