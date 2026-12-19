import { DataTypes } from 'sequelize';
import { sequelize } from '../config/database.js';

export const Notification = sequelize.define(
  'Notification',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    recipientId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'recipient_id',
    },
    title: {
      type: DataTypes.STRING(200),
      allowNull: false,
    },
    message: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    type: {
      type: DataTypes.STRING(60),
      allowNull: false,
    },
    referenceId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'reference_id',
    },
    referenceType: {
      type: DataTypes.STRING(50),
      allowNull: true,
      field: 'reference_type',
    },
    eventKey: {
      type: DataTypes.STRING(150),
      allowNull: true,
      field: 'event_key',
    },
    isRead: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'is_read',
    },
  },
  {
    tableName: 'notifications',
    indexes: [
      {
        name: 'idx_notifications_recipient_read_created',
        fields: ['recipient_id', 'is_read', 'created_at'],
      },
      {
        name: 'idx_notifications_reference',
        fields: ['reference_type', 'reference_id'],
      },
      {
        name: 'uq_notifications_recipient_event',
        unique: true,
        fields: ['recipient_id', 'event_key'],
      },
    ],
  }
);
