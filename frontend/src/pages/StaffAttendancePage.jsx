import { Box, Card, CardContent, Chip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { CalendarClock, Clock } from 'lucide-react';

export default function StaffAttendancePage() {
  return (
    <Box
      sx={{
        minHeight: { xs: 'calc(100vh - 140px)', sm: 'calc(100vh - 180px)' },
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        px: { xs: 1, sm: 2 },
        py: { xs: 3, sm: 4 },
        animation: 'fadeIn 0.5s ease-out',
      }}
    >
      <Card
        sx={{
          width: '100%',
          maxWidth: 540,
          textAlign: 'center',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* Subtle top accent bar matching the primary theme color */}
        <Box
          sx={{
            height: 4,
            width: '100%',
            background: (theme) =>
              `linear-gradient(90deg, ${theme.palette.primary.main}, ${theme.palette.info.main})`,
          }}
        />

        <CardContent
          sx={{
            p: { xs: 3.5, sm: 5 },
            '&:last-child': { pb: { xs: 4, sm: 5.5 } },
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
          }}
        >
          {/* Centered icon illustration */}
          <Box
            sx={{
              width: { xs: 76, sm: 88 },
              height: { xs: 76, sm: 88 },
              borderRadius: '24px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              mb: 3,
              color: 'primary.main',
              backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.1),
              border: '1px solid',
              borderColor: (theme) => alpha(theme.palette.primary.main, 0.2),
              boxShadow: (theme) => `0 8px 24px -6px ${alpha(theme.palette.primary.main, 0.2)}`,
            }}
          >
            <CalendarClock size={40} strokeWidth={1.75} />
          </Box>

          {/* Subtle Coming Soon badge */}
          <Chip
            icon={<Clock size={14} />}
            label="Coming Soon"
            size="small"
            sx={{
              mb: 2,
              px: 0.75,
              fontWeight: 600,
              fontSize: '0.75rem',
              letterSpacing: '0.03em',
              color: 'primary.main',
              backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.08),
              border: '1px solid',
              borderColor: (theme) => alpha(theme.palette.primary.main, 0.22),
              '& .MuiChip-icon': {
                color: 'primary.main',
              },
            }}
          />

          {/* Main heading */}
          <Typography
            variant="h4"
            component="h1"
            sx={{
              fontWeight: 700,
              fontSize: { xs: '1.65rem', sm: '2rem' },
              color: 'text.primary',
              letterSpacing: '-0.02em',
              mb: 1.5,
            }}
          >
            Staff Attendance
          </Typography>

          {/* Subtitle */}
          <Typography
            variant="body1"
            color="text.secondary"
            sx={{
              maxWidth: 420,
              lineHeight: 1.65,
              fontSize: { xs: '0.9375rem', sm: '1rem' },
            }}
          >
            We&apos;re working on this module. Staff attendance management will be available in a future update.
          </Typography>
        </CardContent>
      </Card>
    </Box>
  );
}
