const mongoose = require('mongoose');

const crmSettingSchema = new mongoose.Schema({
  key: {
    type: String,
    required: true,
    unique: true,
    default: 'crm_product_settings'
  },
  // Who receives email when a new lead comes for CRM product
  leadDeliveryEmails: {
    type: String,
    default: process.env.SUPERADMIN_EMAIL || 'pravat@hutechsolutions.com'
  },
  notificationSubject: {
    type: String,
    default: '[SahajCRM] New CRM Product Enquiry Received'
  },
  sendEmailNotification: {
    type: Boolean,
    default: true
  },
  sendProspectConfirmation: {
    type: Boolean,
    default: true
  },
  updatedBy: {
    type: String,
    default: 'system'
  }
}, { timestamps: true });

module.exports = mongoose.model('CrmSetting', crmSettingSchema);
