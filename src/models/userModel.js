const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true
  },
  email: {
    type: String,
    required: true,
    trim: true,
    lowercase: true
  },
  password: {
    type: String,
    required: true
  },
  role: {
    type: String,
    enum: ['superadmin', 'super_user', 'super_editor', 'super_viewer', 'company_admin', 'company_editor', 'company_viewer', 'company_sales'],
    default: 'company_admin'
  },
  phone: {
    type: String,
    trim: true,
    default: ''
  },
  department: {
    type: String,
    trim: true,
    default: ''
  },
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    default: null
  },
  status: {
    type: String,
    enum: ['pending', 'invited', 'active', 'inactive'],
    default: 'active'
  },
  inviteAccepted: {
    type: Boolean,
    default: true
  },
  accessibleWebsites: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Website'
  }],
  mfaSecret: {
    type: String
  },
  emailOtp: {
    type: String
  },
  mfaEnabled: {
    type: Boolean,
    default: false
  },
  mustChangePassword: {
    type: Boolean,
    default: false
  },
  setupToken: {
    type: String,
    default: null
  },
  setupTokenExpires: {
    type: Date,
    default: null
  },
  lastLoginAt: {
    type: Date,
    default: null
  }
}, { timestamps: true });

// Compound unique index: Same email can exist in different companies,
// but within the same company, duplicate emails are strictly prohibited.
userSchema.index({ email: 1, companyId: 1 }, { unique: true });
userSchema.index({ companyId: 1 });
userSchema.index({ email: 1, role: 1 });

module.exports = mongoose.model('User', userSchema);