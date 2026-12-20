# HostelSpace

HostelSpace is a hostel management application with a React web interface and an Express API backed by MySQL. The repository contains separate `frontend` and `backend` projects.

## Features

- Role-based accounts for Admin, Rector, and Student
- Hostel blocks, floors, rooms, room status, and bed allocations
- Student and staff records
- Student attendance and analytics
- Complaints and notifications
- Departments and courses
- Student payment records and payment flows
- Admin dashboard and student-facing dashboard

The frontend is being integrated with the API incrementally; some screens and data flows may still use local application state.

## Account setup and sign-in

- **Admin:** The initial Admin account is seeded using `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `backend/.env`. Use the values configured for your environment; change the development defaults before deployment.
- **Rector:** An Admin creates a Rector account from staff registration by enabling system access and assigning a login email and password.
- **Student:** An Admin registers the student. The student signs in with their registered email and date of birth as the initial password, formatted `DDMMYYYY` (for example, 20 February 2005 is `20022005`). Students can change their password through the password-change flow.

## Technology

**Frontend:** React, Vite, React Router, Material UI, Recharts, React Hook Form, and Yup.

**Backend:** Node.js, Express, Sequelize, and MySQL. The API also uses JWT authentication, bcryptjs password hashing, Helmet, CORS, and Morgan.

## Repository layout

```text
backend/
  src/
    config/       Environment and database configuration
    controllers/  API request handlers
    middleware/   Authentication and error handling
    migrations/   Database migrations
    models/       Sequelize models and associations
    routes/       Express API routes
    services/     Seeding and domain services
frontend/
  src/
    components/   Shared and feature-specific UI
    contexts/     Authentication, room, and theme state
    pages/        Application pages
    services/     Frontend service hooks
```

## Requirements

- Node.js and npm
- MySQL

## Run locally

### 1. Configure the backend

Create a MySQL database (the default name is `hostelspace`), then open a terminal in `backend`:

```powershell
Copy-Item .env.example .env
npm install
```

Edit `backend/.env` with your database credentials and a long, random `JWT_SECRET`. Set a secure Admin seed password before starting the API. Do not commit `.env` or use development credentials in a deployed environment.

Start the backend:

```powershell
npm run dev
```

The API listens on `http://localhost:5000` by default. It authenticates to the configured database, synchronizes Sequelize models, and seeds the configured Admin account and default departments when needed. Check `GET http://localhost:5000/api/health` for service health.

### 2. Configure and run the frontend

In another terminal, open `frontend`:

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

The frontend uses `VITE_API_URL` as its API base URL; the example points to `http://localhost:5000/api`. Vite prints the local frontend URL when the development server starts.

## Environment configuration

The backend reads these settings from `backend/.env`:

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Runtime environment |
| `PORT` | API port |
| `FRONTEND_URL` | Allowed frontend origin or comma-separated origins |
| `DB_HOST`, `DB_PORT` | MySQL host and port |
| `DB_NAME`, `DB_USER`, `DB_PASSWORD` | MySQL database connection |
| `JWT_SECRET` | Secret used to sign and verify JWTs |
| `JWT_EXPIRES_IN` | JWT lifetime |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | Initial Admin account credentials |

The frontend reads `VITE_API_URL` from `frontend/.env`.

## API overview

All API paths are prefixed with `/api`. Except for health and the listed authentication endpoints, routes use JWT authentication.

| Route group | Endpoints |
| --- | --- |
| Health | `GET /health` |
| Authentication | `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`, `POST /auth/change-password` |
| Hostel | `/hostel/blocks`, `/hostel/blocks/:blockId`, `/hostel/blocks/:blockId/floors`, `/hostel/rooms`, `/hostel/rooms/bulk`, `/hostel/rooms/:roomId/students`, `/hostel/rooms/:roomId/operational-status`, `/hostel/floors/:floorId/rooms` |
| Students | `/students`, `/students/:id`, `/students/:id/status`, `/students/:id/reset-password`, `/students/attendance/analytics`, `/students/finance/analytics`, `/students/:id/payment/order`, `/students/:id/payment/verify` |
| Staff | `/staff`, `/staff/:id` |
| Allocations | `POST /allocations`, `PATCH /allocations/:allocationId/vacate` |
| Complaints | `/complaints`, `/complaints/my`, `/complaints/:id`, `/complaints/my/:id` |
| Departments and courses | `/departments`, `/departments/:id`, `/departments/:departmentId/courses`, `/departments/courses/:courseId` |
| Payments | `/payments`, `/payments/student/:studentId`, `/payments/:id` |
| Notifications | `/notifications`, `/notifications/unread-count`, `/notifications/read-all`, `/notifications/:id/read` |
| Bootstrap utilities | `POST /bootstrap/local-storage`, `DELETE /bootstrap/attendance/today` |

Use the route files under `backend/src/routes/` as the source of truth for supported methods and role restrictions.

## Useful commands

Run these from the relevant project directory:

| Project | Command | Purpose |
| --- | --- | --- |
| Backend | `npm run dev` | Start the API with Nodemon |
| Backend | `npm start` | Start the API |
| Backend | `npm run lint` | Run the configured Node syntax checks |
| Backend | `npm run migrate:reg-numbers` | Run the registration-number migration script |
| Frontend | `npm run dev` | Start the Vite development server |
| Frontend | `npm run build` | Create a production build in `dist` |
| Frontend | `npm run lint` | Run ESLint |
| Frontend | `npm run preview` | Preview the production build |
