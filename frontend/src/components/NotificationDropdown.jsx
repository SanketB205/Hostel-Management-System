import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Grow,
  IconButton,
  Paper,
  Typography,
  useTheme,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import {
  AlertCircle,
  Bed,
  Bell,
  BellOff,
  CalendarCheck,
  CheckCheck,
  CheckCircle2,
  CreditCard,
  Megaphone,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import { notifications as notificationsApi } from '../api';
import { useAuth } from '../contexts/AuthContext';

const NOTIFICATION_ICON_CONFIG = {
  complaint_created: { Icon: Wrench, paletteKey: 'warning' },
  complaint_status_updated: { Icon: RefreshCw, paletteKey: 'info' },
  complaint_resolved: { Icon: CheckCircle2, paletteKey: 'success' },
  payment_success: { Icon: CreditCard, paletteKey: 'success' },
  payment_failed: { Icon: AlertCircle, paletteKey: 'error' },
  payment_recorded: { Icon: CreditCard, paletteKey: 'success' },
  room_allocated: { Icon: Bed, paletteKey: 'primary' },
  student_present: { Icon: CheckCircle2, paletteKey: 'success' },
  student_absent: { Icon: CalendarCheck, paletteKey: 'warning' },
  student_late: { Icon: CalendarCheck, paletteKey: 'warning' },
  student_outing: { Icon: CalendarCheck, paletteKey: 'info' },
  leave_approved: { Icon: CalendarCheck, paletteKey: 'primary' },
  attendance_updated: { Icon: RefreshCw, paletteKey: 'info' },
  default: { Icon: Megaphone, paletteKey: 'primary' },
};

function formatRelativeTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 60) return 'Just now';

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes} min ago`;

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;

  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function NotificationDropdown() {
  const theme = useTheme();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [markingAll, setMarkingAll] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);

  const fetchNotifications = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    try {
      const res = await notificationsApi.list({ limit: 30 });
      setNotifications(res?.data || []);
      setUnreadCount(Number(res?.unreadCount || 0));
    } catch (err) {
      setError(err.message || 'Failed to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  // Poll unread count periodically while authenticated
  useEffect(() => {
    if (!user) return undefined;

    let active = true;
    const pollUnreadCount = async () => {
      try {
        const res = await notificationsApi.unreadCount();
        if (active) setUnreadCount(Number(res?.unreadCount || 0));
      } catch (err) {
        console.error('Failed to fetch unread notification count:', err);
      }
    };

    pollUnreadCount();
    const interval = setInterval(pollUnreadCount, 15000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [user]);

  // Close on outside click or Escape key
  useEffect(() => {
    if (!open) return undefined;

    const handleOutsidePointerDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleOutsidePointerDown);
    document.addEventListener('touchstart', handleOutsidePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handleOutsidePointerDown);
      document.removeEventListener('touchstart', handleOutsidePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleToggle = () => {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      fetchNotifications();
    }
  };

  const handleMarkAsRead = async (notification) => {
    if (!notification || notification.isRead) return;

    // Optimistic update
    setNotifications((prev) =>
      prev.map((item) => (item.id === notification.id ? { ...item, isRead: true } : item))
    );
    setUnreadCount((prev) => Math.max(0, prev - 1));

    try {
      const res = await notificationsApi.markAsRead(notification.id);
      if (typeof res?.unreadCount === 'number') {
        setUnreadCount(res.unreadCount);
      }
    } catch (err) {
      // Revert optimistic update on failure
      setNotifications((prev) =>
        prev.map((item) => (item.id === notification.id ? { ...item, isRead: false } : item))
      );
      setUnreadCount((prev) => prev + 1);
      setError(err.message || 'Failed to mark notification as read.');
    }
  };

  const handleMarkAllAsRead = async () => {
    if (unreadCount === 0 || markingAll) return;
    setMarkingAll(true);
    setError('');
    try {
      await notificationsApi.markAllAsRead();
      setNotifications((prev) => prev.map((item) => (item.isRead ? item : { ...item, isRead: true })));
      setUnreadCount(0);
    } catch (err) {
      setError(err.message || 'Failed to mark all notifications as read.');
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <Box ref={containerRef} sx={{ position: 'relative' }}>
      <IconButton
        ref={triggerRef}
        onClick={handleToggle}
        aria-label="Notifications"
        aria-expanded={open}
        aria-haspopup="true"
        sx={{
          backgroundColor: open ? alpha(theme.palette.primary.main, 0.08) : 'background.default',
          border: 1,
          borderColor: open ? 'primary.main' : 'divider',
          transition: 'all 0.2s ease',
          '&:hover': {
            backgroundColor: open ? alpha(theme.palette.primary.main, 0.12) : 'action.hover',
          },
        }}
      >
        <Badge
          badgeContent={unreadCount}
          color="error"
          max={99}
          sx={{ '& .MuiBadge-badge': { fontWeight: 700 } }}
        >
          <Bell
            size={20}
            color={open ? theme.palette.primary.main : theme.palette.text.secondary}
          />
        </Badge>
      </IconButton>

      <Grow
        in={open}
        style={{ transformOrigin: 'top right' }}
        timeout={180}
        unmountOnExit
      >
        <Paper
          role="region"
          aria-label="Notifications panel"
          elevation={0}
          onClick={(e) => e.stopPropagation()}
          sx={{
            position: { xs: 'fixed', sm: 'absolute' },
            top: { xs: 78, sm: 'calc(100% + 10px)' },
            left: { xs: 12, sm: 'auto' },
            right: { xs: 12, sm: 0 },
            width: { xs: 'auto', sm: 390 },
            maxWidth: { xs: 'calc(100vw - 24px)', sm: 'calc(100vw - 32px)' },
            borderRadius: '16px',
            border: '1px solid',
            borderColor: 'divider',
            backgroundColor: 'background.paper',
            boxShadow:
              theme.palette.mode === 'light'
                ? '0 16px 36px -6px rgba(15, 23, 42, 0.14), 0 6px 16px -4px rgba(15, 23, 42, 0.08)'
                : '0 16px 36px -6px rgba(0, 0, 0, 0.55), 0 6px 16px -4px rgba(0, 0, 0, 0.4)',
            zIndex: (t) => t.zIndex.modal + 20,
            overflow: 'hidden',
          }}
        >
          {/* Dropdown Header */}
          <Box
            sx={{
              px: 2.5,
              py: 2,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1.5,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 700, color: 'text.primary' }}>
                Notifications
              </Typography>
              <Chip
                label={`${unreadCount} unread`}
                size="small"
                sx={{
                  height: 22,
                  fontSize: '0.72rem',
                  fontWeight: 600,
                  color: unreadCount > 0 ? 'primary.main' : 'text.secondary',
                  backgroundColor:
                    unreadCount > 0
                      ? alpha(theme.palette.primary.main, 0.1)
                      : alpha(theme.palette.text.secondary, 0.1),
                }}
              />
            </Box>

            <Button
              size="small"
              startIcon={<CheckCheck size={15} />}
              onClick={handleMarkAllAsRead}
              disabled={unreadCount === 0 || markingAll}
              sx={{
                fontSize: '0.78rem',
                fontWeight: 600,
                px: 1,
                py: 0.5,
                minWidth: 'auto',
                borderRadius: '8px',
                color: unreadCount > 0 ? 'primary.main' : 'text.disabled',
                '&:hover': {
                  backgroundColor: alpha(theme.palette.primary.main, 0.08),
                },
              }}
            >
              Mark all as read
            </Button>
          </Box>

          <Divider />

          {/* Vertically Scrollable Notification List */}
          <Box
            sx={{
              maxHeight: { xs: 'calc(100vh - 180px)', sm: 360 },
              overflowY: 'auto',
              '&::-webkit-scrollbar': { width: 6 },
              '&::-webkit-scrollbar-thumb': {
                backgroundColor: alpha(theme.palette.text.secondary, 0.25),
                borderRadius: 3,
              },
            }}
          >
            {loading && notifications.length === 0 ? (
              <Box
                sx={{
                  py: 5,
                  px: 3,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 1.5,
                }}
              >
                <CircularProgress size={26} />
                <Typography variant="caption" color="text.secondary">
                  Loading notifications...
                </Typography>
              </Box>
            ) : error && notifications.length === 0 ? (
              <Box
                sx={{
                  py: 5,
                  px: 3,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                }}
              >
                <AlertCircle size={28} color={theme.palette.error.main} style={{ marginBottom: 8 }} />
                <Typography variant="body2" sx={{ fontWeight: 600, color: 'text.primary' }}>
                  Could not load notifications
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, mb: 1.5 }}>
                  {error}
                </Typography>
                <Button size="small" variant="outlined" onClick={fetchNotifications}>
                  Retry
                </Button>
              </Box>
            ) : notifications.length === 0 ? (
              <Box
                sx={{
                  py: 5,
                  px: 3,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  color: 'text.secondary',
                }}
              >
                <BellOff size={32} style={{ opacity: 0.45, marginBottom: 10 }} />
                <Typography variant="body2" sx={{ fontWeight: 600, color: 'text.primary' }}>
                  No notifications yet
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5 }}>
                  You&apos;re all caught up. Updates will appear here.
                </Typography>
              </Box>
            ) : (
              <>
                {error && (
                  <Box
                    sx={{
                      px: 2.5,
                      py: 1,
                      backgroundColor: alpha(theme.palette.error.main, 0.08),
                      borderBottom: '1px solid',
                      borderColor: 'divider',
                    }}
                  >
                    <Typography variant="caption" color="error.main" sx={{ fontWeight: 500 }}>
                      {error}
                    </Typography>
                  </Box>
                )}

                {notifications.map((item, index) => {
                  const { Icon, paletteKey } =
                    NOTIFICATION_ICON_CONFIG[item.type] || NOTIFICATION_ICON_CONFIG.default;
                  const accentColor = theme.palette[paletteKey]?.main || theme.palette.primary.main;

                  return (
                    <Box
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleMarkAsRead(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleMarkAsRead(item);
                        }
                      }}
                      sx={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 1.75,
                        px: 2.5,
                        py: 1.75,
                        cursor: item.isRead ? 'default' : 'pointer',
                        borderBottom: index < notifications.length - 1 ? '1px solid' : 'none',
                        borderColor: 'divider',
                        backgroundColor: item.isRead
                          ? 'transparent'
                          : alpha(theme.palette.primary.main, 0.04),
                        transition: 'background-color 0.15s ease',
                        '&:hover': {
                          backgroundColor: item.isRead
                            ? 'action.hover'
                            : alpha(theme.palette.primary.main, 0.08),
                        },
                        '&:focus-visible': {
                          outline: `2px solid ${theme.palette.primary.main}`,
                          outlineOffset: '-2px',
                        },
                      }}
                    >
                      {/* Category Icon */}
                      <Box
                        sx={{
                          width: 38,
                          height: 38,
                          borderRadius: '10px',
                          flexShrink: 0,
                          mt: 0.25,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: accentColor,
                          backgroundColor: alpha(accentColor, 0.12),
                        }}
                      >
                        <Icon size={18} />
                      </Box>

                      {/* Content */}
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Box
                          sx={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 1,
                          }}
                        >
                          <Typography
                            variant="body2"
                            sx={{
                              fontWeight: item.isRead ? 500 : 700,
                              color: 'text.primary',
                              lineHeight: 1.35,
                            }}
                          >
                            {item.title}
                          </Typography>

                          {!item.isRead && (
                            <Box
                              aria-label="Unread notification"
                              sx={{
                                width: 8,
                                height: 8,
                                borderRadius: '50%',
                                flexShrink: 0,
                                backgroundColor: 'primary.main',
                              }}
                            />
                          )}
                        </Box>

                        <Typography
                          variant="caption"
                          sx={{
                            color: 'text.secondary',
                            display: 'block',
                            mt: 0.4,
                            lineHeight: 1.45,
                          }}
                        >
                          {item.message}
                        </Typography>

                        <Typography
                          variant="caption"
                          sx={{
                            color: item.isRead ? 'text.disabled' : 'primary.main',
                            fontWeight: 500,
                            fontSize: '0.72rem',
                            display: 'block',
                            mt: 0.6,
                          }}
                        >
                          {formatRelativeTime(item.createdAt)}
                        </Typography>
                      </Box>
                    </Box>
                  );
                })}
              </>
            )}
          </Box>
        </Paper>
      </Grow>
    </Box>
  );
}
