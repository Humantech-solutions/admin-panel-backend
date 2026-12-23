const Contact = require('../models/contactModel');
const Career = require('../models/careerModel');
const { sendEmail } = require('../utils/emailUtil');
const { resolveCompanyAndWebsite } = require('../utils/resolverUtil');
const { resolveHierarchyAndScopeFilter } = require('../utils/permissionUtil');
const { resolveContactCategory } = require('../utils/categoryUtil');
const { classifyRecord } = require('../services/enquiryClassifier');
const { CATEGORIES } = require('../models/classificationFields');

// SUBMIT CONTACT FORM
exports.submitContact = async (req, res) => {
  try {
    const { name, email, phone, subject, message, pageTitle, pageUrl, category } = req.body;
    
    if (!name || !email) {
      return res.status(400).json({ success: false, message: 'Name and email are required.' });
    }

    const resolved = await resolveCompanyAndWebsite(req.body, req);
    const resolvedProject = resolved.projectSlug;
    const resolvedCompanyName = resolved.companyName;
    const contactNotificationEmail = resolved.contactNotificationEmail;
    const emailFromName = resolved.fromEmailName;
    const contactSmtp = resolved.contactSmtp;

    const formCategory = resolveContactCategory(category, pageUrl);

    const newContact = new Contact({
      name,
      email,
      phone,
      subject: subject || 'General Contact Inquiry',
      message: message || 'Inquiry submitted from website contact form.',
      pageTitle,
      pageUrl,
      // Starts in the tab of the form used; classification may move it.
      category: formCategory,
      originalCategory: formCategory,
      originalFormName: category || undefined,
      ai: { status: 'pending' },
      companyId: resolved.companyId,
      websiteId: resolved.websiteId
    });

    await newContact.save();
    // Runs in the background so the visitor is not kept waiting.
    classifyRecord(Contact, newContact._id);
    
    // 1. Send "Thank You" email to the user
    await sendEmail({
      to: email,
      fromName: emailFromName,
      smtpConfig: contactSmtp,
      subject: `Thank you for contacting ${resolvedCompanyName}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 12px; background-color: #ffffff;">
          <div style="text-align: center; padding-bottom: 20px;">
            <h2 style="color: #11253e; margin: 0;">Thank You for Reaching Out!</h2>
          </div>
          
          <p style="color: #333; font-size: 16px; line-height: 1.6;">Hi <strong>${name}</strong>,</p>
          
          <p style="color: #333; font-size: 16px; line-height: 1.6;">
            We have received your message regarding <strong>"${subject || 'General Inquiry'}"</strong>. 
            Thank you for your interest in ${resolvedCompanyName}. 
          </p>
          
          <p style="color: #333; font-size: 16px; line-height: 1.6;">
            Our team is currently reviewing your request and will get back to you as soon as possible. 
            In the meantime, feel free to explore our website to learn more about our services.
          </p>
          
          <div style="margin: 30px 0; border-top: 1px solid #eee; padding-top: 20px;">
            <p style="color: #777; font-size: 14px; margin-bottom: 5px;">Best Regards,</p>
            <p style="color: #11253e; font-weight: bold; font-size: 16px; margin: 0;">The ${resolvedCompanyName} Team</p>
            <p style="color: #f99d1c; font-size: 12px; margin-top: 5px;">Innovating for a better tomorrow.</p>
          </div>
          
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 11px; color: #aaa; text-align: center;">This is an automated response. Please do not reply directly to this email.</p>
        </div>
      `
    });

    // 2. Trigger automated notification email to admin
    const rawAdminUrl = process.env.ADMIN_URL || 'https://admin.hutechsolutions.ai';
    const adminUrl = rawAdminUrl.replace(/admin\.hutechsolutions\.in/g, 'admin.hutechsolutions.ai');
    const adminLink = `${adminUrl}/admin/dashboard/contact-form?project=${resolvedProject}`;
    
    await sendEmail({
      to: contactNotificationEmail,
      fromName: `${resolvedCompanyName} Admin Portal`,
      smtpConfig: contactSmtp,
      subject: `[${resolvedCompanyName}] New Lead: User inquiry from ${pageTitle || 'Website'}`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
          <h2 style="color: #11253e; border-bottom: 2px solid #f99d1c; padding-bottom: 10px;">New Contact Inquiry Received</h2>
          
          <p style="font-size: 15px; color: #333; margin-bottom: 20px;">
            This user contacted via the <strong>${pageTitle || 'N/A'}</strong> page and wants to know more regarding it.
          </p>

          <table style="width: 100%; border-collapse: collapse;">
            <tr style="background-color: #f9f9f9;">
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase; width: 120px;">Name</td>
              <td style="padding: 10px; color: #11253e; font-weight: bold;">${name}</td>
            </tr>
            <tr>
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Email</td>
              <td style="padding: 10px; color: #11253e;"><a href="mailto:${email}">${email}</a></td>
            </tr>
            <tr style="background-color: #f9f9f9;">
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Phone</td>
              <td style="padding: 10px; color: #11253e;">${phone || 'Not provided'}</td>
            </tr>
            <tr>
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Subject</td>
              <td style="padding: 10px; color: #11253e;">${subject || 'N/A'}</td>
            </tr>
            <tr style="background-color: #f9f9f9;">
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase; vertical-align: top;">Message</td>
              <td style="padding: 10px; color: #11253e; line-height: 1.5;">${message}</td>
            </tr>
            <tr>
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Category</td>
              <td style="padding: 10px; color: #11253e;">${category || 'Website General Form'}</td>
            </tr>
            <tr style="background-color: #f9f9f9;">
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Source Page</td>
              <td style="padding: 10px; color: #11253e;">
                <a href="${pageUrl || '#'}" style="color: #f99d1c; text-decoration: none;">${pageTitle || 'Visit Page'}</a>
              </td>
            </tr>
          </table>
          
          <div style="margin: 30px 0; text-align: center;">
            <a href="${adminLink}" style="background-color: #11253e; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold; font-size: 14px; text-transform: uppercase; letter-spacing: 1px;">View in Admin Dashboard</a>
          </div>
          
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 11px; color: #aaa;">This notification was sent automatically from ${resolvedCompanyName} CRM.</p>
        </div>
      `
    });

    res.json({ success: true, message: "Contact inquiry submitted successfully" });
  } catch (error) {
    console.error("Contact submission error:", error);
    res.status(500).json({ success: false, message: "Server error during submission" });
  }
};

// Shape a job application like a contact row for the inquiry tabs.
const toInquiryRow = (app) => ({
  _id: app._id,
  isCareerApplication: true,
  name: app.name,
  email: app.email,
  phone: app.phone || app.linkedin,
  linkedin: app.linkedin,
  subject: app.subject || 'Job Application: ' + (app.pageTitle || 'Careers'),
  message: app.message || (app.resume ? 'Resume: ' + app.resume : 'Applied via careers page.'),
  pageTitle: app.pageTitle,
  pageUrl: app.pageUrl,
  category: app.category || 'Career',
  originalCategory: app.originalCategory || 'Career',
  originalFormName: app.originalFormName || 'Career Application',
  ai: app.ai,
  reviewRequired: app.reviewRequired,
  reviewStatus: app.reviewStatus,
  categoryCorrectedAt: app.categoryCorrectedAt,
  status: app.status || 'New',
  submittedAt: app.appliedAt || app.createdAt,
  createdAt: app.createdAt,
  companyId: app.companyId,
  websiteId: app.websiteId,
  resume: app.resume
});

// GET ALL CONTACTS (with strict tenant isolation)
exports.getAllContacts = async (req, res) => {
  try {
    const { category } = req.query;

    const filterRes = await resolveHierarchyAndScopeFilter(req, res);
    if (!filterRes.success) return;
    const filter = filterRes.filter;

    if (category) filter.category = new RegExp(`^${category}$`, 'i');

    let contacts = await Contact.find(filter)
      .populate('companyId', 'name slug')
      .populate('websiteId', 'name slug url')
      .sort({ submittedAt: -1 })
      .lean();

    // Job applications are listed here too, under their final category. They are
    // read from their own collection, so nothing is stored twice.
    const wanted = category ? CATEGORIES.find((c) => c.toLowerCase() === String(category).toLowerCase()) : null;
    if (!category || wanted) {
      const clauses = [filter.$or ? { $or: filter.$or } : {}, { type: { $ne: 'brochure' } }];
      const scope = { ...filter };
      delete scope.$or;
      delete scope.category;
      clauses.push(scope);
      // Applications saved before classification have no category: they are Career.
      if (wanted === 'Career') clauses.push({ $or: [{ category: 'Career' }, { category: { $exists: false } }] });
      else if (wanted) clauses.push({ category: wanted });

      const apps = await Career.find({ $and: clauses })
        .populate('companyId', 'name slug')
        .populate('websiteId', 'name slug url')
        .sort({ appliedAt: -1 })
        .lean();

      contacts = [...contacts, ...apps.map(toInquiryRow)].sort(
        (a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime()
      );
    }

    // Include Sales Leads in "All Inquiries" (when no category filter is active)
    if (!category) {
      try {
        const SalesLead = require('../models/salesLeadModel');
        const salesQuery = { isArchived: false };
        // The scope filter may express the company inside $or, so read it from the
        // resolved scope too. Company users are always limited to their own company.
        const isSuper = ['superadmin', 'super_user', 'super_editor', 'super_viewer'].includes(req.user.role);
        const salesCompanyId = isSuper ? filterRes.company?._id || filter.companyId : req.user.companyId;
        if (salesCompanyId) salesQuery.companyId = salesCompanyId;
        const salesLeads = await SalesLead.find(salesQuery)
          .populate('companyId', 'name slug')
          .populate('assignedTo', 'name email')
          .populate('createdBy', 'name email')
          .sort({ createdAt: -1 })
          .lean();

        const mappedSales = salesLeads.map((lead) => {
          const ownerName = lead.assignedTo?.name || lead.createdBy?.name || lead.assignedTo?.email || 'Sales Team';
          const sourceLabel = lead.leadSource === 'Manual' ? 'Sales Sourced' : (lead.leadSource || 'Sales Sourced');
          return {
            _id: lead._id,
            isSalesLead: true,
            name: lead.leadName,
            email: lead.email,
            phone: lead.phone || '',
            subject: lead.serviceInterestedIn || lead.companyName || 'Sales Lead',
            message: lead.description || lead.notes || `Lead created by ${ownerName}.`,
            pageTitle: sourceLabel,
            pageUrl: lead.website || '',
            salesRepName: ownerName,
            salesRepEmail: lead.assignedTo?.email || lead.createdBy?.email || '',
            category: 'Sales',
            status: lead.status || 'New',
            submittedAt: lead.createdAt,
            createdAt: lead.createdAt,
            companyId: lead.companyId,
            duplicateStatus: lead.duplicateStatus || 'none',
            duplicateOfLeadId: lead.duplicateOfLeadId || null,
          };
        });

        contacts = [...contacts, ...mappedSales].sort(
          (a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime()
        );
      } catch (err) {
        console.warn('Sales leads merge warning:', err.message);
      }
    }

    res.json({ success: true, contacts });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ success: false, message: "Server error fetching contacts" });
  }
};

// GET SINGLE CONTACT
exports.getContactById = async (req, res) => {
  try {
    const filterRes = await resolveHierarchyAndScopeFilter(req, res);
    if (!filterRes.success) return;
    const contact = await Contact.findOne({ $and: [{ _id: req.params.id }, filterRes.filter] })
      .populate('companyId', 'name slug')
      .lean();
    if (!contact) {
      return res.status(404).json({ success: false, message: "Contact not found" });
    }
    res.json({ success: true, contact });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ success: false, message: "Server error fetching contact" });
  }
};

// Find a contact or job application, only inside the user's own scope.
// Returns null after sending a response when there is nothing to work on.
async function findInScope(req, res) {
  const filterRes = await resolveHierarchyAndScopeFilter(req, res);
  if (!filterRes.success) return null;
  const query = { $and: [{ _id: req.params.id }, filterRes.filter] };

  for (const Model of [Contact, Career]) {
    const record = await Model.findOne(query).lean();
    if (record) return { Model, record };
  }
  res.status(404).json({ success: false, message: 'Inquiry not found.' });
  return null;
}

// UPDATE STATUS
exports.updateStatus = async (req, res) => {
  try {
    const { status } = req.body;
    const found = await findInScope(req, res);
    if (!found) return;
    const contact = await found.Model.findByIdAndUpdate(
      found.record._id,
      { status },
      { new: true, runValidators: true }
    );
    res.json({ success: true, contact });
  } catch (error) {
    res.status(500).json({ success: false, message: "Server error updating status" });
  }
};

// ADMIN REVIEW: correct the category, or confirm the current one
exports.updateClassification = async (req, res) => {
  try {
    const { category } = req.body || {};
    if (category !== undefined && !CATEGORIES.includes(category)) {
      return res.status(400).json({ success: false, message: 'Unknown category.' });
    }

    const found = await findInScope(req, res);
    if (!found) return;
    const { Model, record } = found;

    const update = { reviewRequired: false, reviewStatus: 'Reviewed' };
    // Confirming also locks the category, so a late AI result cannot move it.
    update.categoryCorrectedBy = req.user.id;
    update.categoryCorrectedAt = new Date();
    if (category) update.category = category;
    // Older records: remember the form used before the first change.
    if (!record.originalCategory) {
      update.originalCategory = record.category || (Model === Career ? 'Career' : 'Contact');
    }

    const contact = await Model.findByIdAndUpdate(record._id, update, { new: true, runValidators: true }).lean();
    res.json({ success: true, contact });
  } catch (error) {
    console.error('Classification update error:', error);
    res.status(500).json({ success: false, message: 'Server error updating classification' });
  }
};

// SEND A MANUAL EMAIL TO AN INQUIRY SENDER
exports.sendContactEmail = async (req, res) => {
  try {
    const subject = String(req.body.subject || '').trim();
    const message = String(req.body.message || '').trim();

    if (!subject || !message) {
      return res.status(400).json({ success: false, message: 'Subject and message are required.' });
    }

    // Only records inside the user's own scope can be emailed
    const filterRes = await resolveHierarchyAndScopeFilter(req, res);
    if (!filterRes.success) return;
    const query = { $and: [{ _id: req.params.id }, filterRes.filter] };

    // The Career category can list job applications alongside contacts
    let record = await Contact.findOne(query).lean();
    const isCareer = !record;
    if (isCareer) record = await Career.findOne(query).lean();

    if (!record) {
      return res.status(404).json({ success: false, message: 'Inquiry not found.' });
    }

    // Recipient comes from the database, never from the request
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(record.email || '')) {
      return res.status(400).json({ success: false, message: 'This inquiry has no valid email address.' });
    }

    const resolved = await resolveCompanyAndWebsite({
      companyId: record.companyId || req.user.companyId,
      websiteId: record.websiteId
    });

    const safeMessage = message
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\r?\n/g, '<br>');

    const result = await sendEmail({
      to: record.email,
      subject,
      fromName: resolved.fromEmailName,
      smtpConfig: isCareer ? resolved.careersSmtp : resolved.contactSmtp,
      html: `<div style="font-family: 'Segoe UI', Tahoma, sans-serif; font-size: 15px; line-height: 1.6; color: #333;">${safeMessage}</div>`
    });

    if (!result.success) {
      return res.status(502).json({ success: false, message: 'Mail server rejected the email. Check SMTP settings.' });
    }

    res.json({ success: true, message: 'Email sent.' });
  } catch (error) {
    console.error("Send email error:", error);
    res.status(500).json({ success: false, message: "Server error sending email" });
  }
};
