const CrmLead = require('../models/crmLeadModel');
const CrmSetting = require('../models/crmSettingModel');
const { sendEmail } = require('../utils/emailUtil');

// Helper to get or initialize default CRM product settings
async function getOrCreateSettings() {
  let settings = await CrmSetting.findOne({ key: 'crm_product_settings' });
  if (!settings) {
    const defaultEmail = (process.env.SUPERADMIN_EMAIL || 'pravat@hutechsolutions.com').toLowerCase().trim();
    settings = await CrmSetting.create({
      key: 'crm_product_settings',
      leadDeliveryEmails: defaultEmail,
      notificationSubject: '[SahajCRM] New CRM Product Enquiry Received',
      sendEmailNotification: true,
      sendProspectConfirmation: true,
      updatedBy: 'system'
    });
  }
  return settings;
}

// 1. PUBLIC: Submit an enquiry for SahajCRM as a product
exports.submitCrmLead = async (req, res) => {
  try {
    const { name, company, email, phone, source } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Full Name is mandatory.' });
    }
    if (!company || !company.trim()) {
      return res.status(400).json({ success: false, message: 'Company Name is mandatory.' });
    }
    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Email ID is mandatory.' });
    }

    const cleanName = name.trim();
    const cleanCompany = company.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone ? phone.trim() : '';

    const newLead = new CrmLead({
      name: cleanName,
      company: cleanCompany,
      email: cleanEmail,
      phone: cleanPhone,
      source: source || 'SahajCRM Product Landing Page'
    });

    await newLead.save();

    // Fetch CRM product lead recipient settings
    const settings = await getOrCreateSettings();
    const recipientEmails = settings.leadDeliveryEmails || process.env.SUPERADMIN_EMAIL || 'pravat@hutechsolutions.com';

    // 1. Dispatch Email Notification to Super Admin / Super User designated recipient(s)
    if (settings.sendEmailNotification !== false && recipientEmails) {
      const adminUrl = process.env.ADMIN_URL || 'https://admin.hutechsolutions.ai';
      const settingsLink = `${adminUrl}/organization/settings`;

      const notificationHtml = `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 620px; margin: auto; padding: 25px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;">
          <div style="border-bottom: 3px solid #f99d1c; padding-bottom: 16px; margin-bottom: 20px;">
            <span style="font-size: 11px; font-weight: 800; color: #f99d1c; text-transform: uppercase; letter-spacing: 1px;">SahajCRM Product Notification</span>
            <h2 style="color: #11253e; margin: 6px 0 0 0; font-size: 22px;">New CRM Product Lead Received</h2>
          </div>
          
          <p style="font-size: 15px; color: #334155; line-height: 1.6; margin-bottom: 20px;">
            A prospective client has submitted an inquiry for <strong>SahajCRM</strong> through the product enquiry form.
          </p>

          <table style="width: 100%; border-collapse: collapse; margin-bottom: 25px; font-size: 14px;">
            <tr style="background-color: #f8fafc;">
              <td style="padding: 12px 14px; color: #64748b; font-weight: 700; width: 140px; border-bottom: 1px solid #e2e8f0;">Prospect Name</td>
              <td style="padding: 12px 14px; color: #11253e; font-weight: 700; border-bottom: 1px solid #e2e8f0;">${cleanName}</td>
            </tr>
            <tr>
              <td style="padding: 12px 14px; color: #64748b; font-weight: 700; border-bottom: 1px solid #e2e8f0;">Company</td>
              <td style="padding: 12px 14px; color: #11253e; font-weight: 700; border-bottom: 1px solid #e2e8f0;">${cleanCompany}</td>
            </tr>
            <tr style="background-color: #f8fafc;">
              <td style="padding: 12px 14px; color: #64748b; font-weight: 700; border-bottom: 1px solid #e2e8f0;">Email ID</td>
              <td style="padding: 12px 14px; color: #11253e; border-bottom: 1px solid #e2e8f0;"><a href="mailto:${cleanEmail}" style="color: #f99d1c; font-weight: 700; text-decoration: none;">${cleanEmail}</a></td>
            </tr>
            <tr>
              <td style="padding: 12px 14px; color: #64748b; font-weight: 700; border-bottom: 1px solid #e2e8f0;">Phone Number</td>
              <td style="padding: 12px 14px; color: #11253e; border-bottom: 1px solid #e2e8f0;">${cleanPhone || 'Not provided'}</td>
            </tr>
            <tr style="background-color: #f8fafc;">
              <td style="padding: 12px 14px; color: #64748b; font-weight: 700; border-bottom: 1px solid #e2e8f0;">Lead Source</td>
              <td style="padding: 12px 14px; color: #11253e; border-bottom: 1px solid #e2e8f0;">${newLead.source}</td>
            </tr>
            <tr>
              <td style="padding: 12px 14px; color: #64748b; font-weight: 700;">Submission Time</td>
              <td style="padding: 12px 14px; color: #11253e;">${new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })} IST</td>
            </tr>
          </table>

          <div style="text-align: center; margin: 30px 0;">
            <a href="${settingsLink}" style="background-color: #11253e; color: #ffffff; padding: 13px 28px; text-decoration: none; border-radius: 8px; font-weight: 700; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; display: inline-block;">
              View Leads in Settings
            </a>
          </div>

          <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
          <p style="font-size: 11px; color: #94a3b8; text-align: center; margin: 0;">
            This email was sent to ${recipientEmails} based on the CRM Product Lead Delivery settings configured by Super Admin.
          </p>
        </div>
      `;

      await sendEmail({
        to: recipientEmails,
        fromName: 'SahajCRM Platform',
        subject: settings.notificationSubject
          ? `${settings.notificationSubject}: ${cleanCompany} (${cleanName})`
          : `[SahajCRM Product Lead] ${cleanCompany} - ${cleanName}`,
        html: notificationHtml
      });
    }

    // 2. Dispatch Confirmation Email to the prospect
    if (settings.sendProspectConfirmation !== false) {
      await sendEmail({
        to: cleanEmail,
        fromName: 'SahajCRM Team',
        subject: `Thank you for contacting SahajCRM, ${cleanName}!`,
        html: `
          <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: auto; padding: 25px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
            <h2 style="color: #11253e; margin-top: 0;">Thank You for Your Interest in SahajCRM!</h2>
            <p style="color: #334155; font-size: 15px; line-height: 1.6;">Hi <strong>${cleanName}</strong>,</p>
            <p style="color: #334155; font-size: 15px; line-height: 1.6;">
              We have received your enquiry for <strong>${cleanCompany}</strong> regarding the SahajCRM platform. 
              Our product specialists are reviewing your request and will reach out to you shortly.
            </p>
            <div style="margin: 25px 0; border-top: 1px solid #e2e8f0; padding-top: 15px;">
              <p style="color: #64748b; font-size: 13px; margin: 0;">Warm Regards,</p>
              <p style="color: #11253e; font-weight: 700; font-size: 15px; margin: 4px 0 0 0;">The SahajCRM Team</p>
            </div>
          </div>
        `
      });
    }

    res.status(201).json({
      success: true,
      message: 'CRM product enquiry submitted successfully.',
      lead: newLead
    });
  } catch (error) {
    console.error('Error submitting CRM product lead:', error);
    res.status(500).json({ success: false, message: 'Server error submitting enquiry', details: error.message });
  }
};

// 2. PROTECTED: Get all CRM product leads
exports.getCrmLeads = async (req, res) => {
  try {
    const leads = await CrmLead.find().sort({ createdAt: -1 });
    res.json({
      success: true,
      count: leads.length,
      leads
    });
  } catch (error) {
    console.error('Error fetching CRM product leads:', error);
    res.status(500).json({ success: false, message: 'Server error fetching leads', details: error.message });
  }
};

// 3. PROTECTED: Get CRM product lead delivery settings
exports.getCrmSettings = async (req, res) => {
  try {
    const settings = await getOrCreateSettings();
    res.json({
      success: true,
      settings
    });
  } catch (error) {
    console.error('Error fetching CRM settings:', error);
    res.status(500).json({ success: false, message: 'Server error fetching settings', details: error.message });
  }
};

// 4. PROTECTED (Super Admin & Super User only): Update CRM product lead delivery settings
exports.updateCrmSettings = async (req, res) => {
  try {
    const {
      leadDeliveryEmails,
      notificationSubject,
      sendEmailNotification,
      sendProspectConfirmation
    } = req.body;

    if (!leadDeliveryEmails || !String(leadDeliveryEmails).trim()) {
      return res.status(400).json({
        success: false,
        message: 'Lead delivery recipient email is mandatory.'
      });
    }

    const cleanEmails = String(leadDeliveryEmails).trim();

    const updateData = {
      leadDeliveryEmails: cleanEmails,
      ...(notificationSubject !== undefined && { notificationSubject: String(notificationSubject).trim() }),
      ...(sendEmailNotification !== undefined && { sendEmailNotification: Boolean(sendEmailNotification) }),
      ...(sendProspectConfirmation !== undefined && { sendProspectConfirmation: Boolean(sendProspectConfirmation) }),
      updatedBy: req.user?.email || 'admin'
    };

    const settings = await CrmSetting.findOneAndUpdate(
      { key: 'crm_product_settings' },
      { $set: updateData },
      { upsert: true, new: true }
    );

    res.json({
      success: true,
      message: 'CRM product lead delivery settings updated successfully.',
      settings
    });
  } catch (error) {
    console.error('Error updating CRM settings:', error);
    res.status(500).json({ success: false, message: 'Server error updating settings', details: error.message });
  }
};
