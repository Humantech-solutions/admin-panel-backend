const Career = require('../models/careerModel');
const Company = require('../models/companyModel');
const { sendEmail } = require('../utils/emailUtil');
const { resolveCompanyAndWebsite } = require('../utils/resolverUtil');
const { resolveHierarchyAndScopeFilter } = require('../utils/permissionUtil');
const { analyzeApplication: analyzeResume, AnalysisError } = require('../services/resumeAnalysisService');
const { classifyRecord } = require('../services/enquiryClassifier');

// SUBMIT APPLICATION
exports.submitApplication = async (req, res) => {
  try {
    const { name, email, linkedin, pageTitle, pageUrl, phone, subject, message } = req.body;
    
    // Server-side validation
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: "Full Name is required" });
    }
    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: "Email Address is required" });
    }
    
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ success: false, message: "Please enter a valid email address" });
    }

    if (!pageTitle || !pageTitle.trim() || !pageUrl || !pageUrl.trim()) {
      return res.status(400).json({ success: false, message: "Source page context is required" });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, message: "Resume / CV file is required" });
    }

    const resolved = await resolveCompanyAndWebsite(req.body, req);
    const resolvedProject = resolved.projectSlug;
    const resolvedCompanyName = resolved.companyName;
    const careersNotificationEmail = resolved.careersNotificationEmail;
    const emailFromName = resolved.fromEmailName;
    const careersSmtp = resolved.careersSmtp;
    
    const resumePath = `/uploads/resumes/${req.file.filename}`;
    
    const newApplication = new Career({
      name: name.trim(),
      email: email.trim(),
      linkedin: linkedin ? linkedin.trim() : undefined,
      pageTitle: pageTitle.trim(),
      pageUrl: pageUrl.trim(),
      resume: resumePath,
      phone,
      subject,
      message,
      originalCategory: 'Career',
      originalFormName: 'Career Application',
      ai: { status: 'pending' },
      companyId: resolved.companyId,
      websiteId: resolved.websiteId
    });

    await newApplication.save();
    // Runs in the background so the applicant is not kept waiting.
    classifyRecord(Career, newApplication._id);

    // 1. Send "Thank You" confirmation email to the applicant (user)
    await sendEmail({
      to: email.trim(),
      fromName: `${emailFromName} Careers`,
      smtpConfig: careersSmtp,
      subject: `Application Received: Thank you for applying to ${resolvedCompanyName}`,
      html: `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 12px; background-color: #ffffff;">
          <div style="text-align: center; padding-bottom: 20px;">
            <h2 style="color: #11253e; margin: 0;">Application Received</h2>
          </div>
          
          <p style="color: #333; font-size: 16px; line-height: 1.6;">Hi <strong>${name}</strong>,</p>
          
          <p style="color: #333; font-size: 16px; line-height: 1.6;">
            Thank you for applying for a career opportunity with <strong>${resolvedCompanyName}</strong>.
          </p>
          
          <p style="color: #333; font-size: 16px; line-height: 1.6;">
            We have successfully received your job application and resume/CV. Our recruitment team is currently reviewing applications and will contact you directly if your qualifications and experience match our requirements.
          </p>
          
          <p style="color: #333; font-size: 16px; line-height: 1.6;">
            We appreciate your interest in joining our team and wish you the best of luck in your job search!
          </p>
          
          <div style="margin: 30px 0; border-top: 1px solid #eee; padding-top: 20px;">
            <p style="color: #777; font-size: 14px; margin-bottom: 5px;">Best Regards,</p>
            <p style="color: #11253e; font-weight: bold; font-size: 16px; margin: 0;">The ${resolvedCompanyName} Careers Team</p>
          </div>
          
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 11px; color: #aaa; text-align: center;">This is an automated response. Please do not reply directly to this email.</p>
        </div>
      `
    });

    // 2. Trigger automated notification email to admin
    const rawAdminUrl = process.env.ADMIN_URL || 'https://admin.hutechsolutions.ai';
    const adminUrl = rawAdminUrl.replace(/admin\.hutechsolutions\.in/g, 'admin.hutechsolutions.ai');
    const backendUrl = process.env.BACKEND_URL || 'https://apis.admin.hutechsolutions.in';
    const adminLink = `${adminUrl}/admin/dashboard/career?project=${resolvedProject}`;
    const resumeDownloadLink = `${backendUrl}${resumePath}`;
    
    await sendEmail({
      to: careersNotificationEmail,
      fromName: `${resolvedCompanyName} Careers`,
      smtpConfig: careersSmtp,
      subject: `New Job Application Received: ${name} (${resolvedCompanyName})`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
          <h2 style="color: #11253e;">New Job Application Received</h2>
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; color: #999; font-size: 12px; text-transform: uppercase; letter-spacing: 1px; width: 120px;">Name</td>
              <td style="padding: 8px 0; color: #11253e; font-weight: bold;">${name}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #999; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">Email</td>
              <td style="padding: 8px 0; color: #11253e;">${email}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #999; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">LinkedIn</td>
              <td style="padding: 8px 0; color: #11253e;">
                ${linkedin ? `<a href="${linkedin}" style="color: #f99d1c;">${linkedin}</a>` : 'Not provided'}
              </td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #999; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">Resume / CV</td>
              <td style="padding: 8px 0; color: #11253e;">
                <a href="${resumeDownloadLink}" style="color: #f99d1c; font-weight: bold; text-decoration: underline;" target="_blank">Download Resume</a>
              </td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #999; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">Page URL</td>
              <td style="padding: 8px 0; color: #11253e;">${pageUrl || 'N/A'}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #999; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">Page Title</td>
              <td style="padding: 8px 0; color: #11253e;">${pageTitle || 'N/A'}</td>
            </tr>
          </table>
          
          <div style="margin: 30px 0; text-align: center;">
            <a href="${adminLink}" style="background-color: #f99d1c; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold; font-size: 14px; text-transform: uppercase; letter-spacing: 1px;">View in Admin Dashboard</a>
          </div>
          
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 11px; color: #aaa;">This notification was sent from the ${resolvedCompanyName} Careers page.</p>
        </div>
      `
    });

    res.json({ success: true, message: "Application submitted successfully" });
  } catch (error) {
    console.error("Submission error:", error);
    res.status(500).json({ success: false, message: "Server error during submission" });
  }
};

// SUBMIT BROCHURE REQUEST
exports.submitBrochureRequest = async (req, res) => {
  try {
    const { name, email, pageTitle, pageUrl } = req.body;
    
    const resolved = await resolveCompanyAndWebsite(req.body, req);
    const resolvedProject = resolved.projectSlug;
    const resolvedCompanyName = resolved.companyName;
    const emailFromName = resolved.fromEmailName;
    
    const newMail = new Career({
      name,
      email,
      pageTitle,
      pageUrl,
      type: 'brochure',
      companyId: resolved.companyId,
      websiteId: resolved.websiteId
    });

    await newMail.save();

    // Trigger automated email (uses direct full URL from .env if provided)
    const envBrochure = (resolvedProject === 'hutech' ? process.env.HUTECH_BROCHURE_URL : process.env.NABHIRA_BROCHURE_URL) || process.env.BROCHURE_URL;
    const brochureLink = (envBrochure && (envBrochure.startsWith('http') && (envBrochure.includes('.pdf') || envBrochure.includes('.doc'))))
      ? envBrochure
      : resolvedProject === 'hutech' 
      ? `${envBrochure || 'https://admin.hutechsolutions.ai'}/Hutech_Careers_Brochure.pdf` 
      : resolvedProject === 'hulabs'
      ? `${envBrochure || 'https://admin.hutechsolutions.ai'}/Hulabs_Careers_Brochure.pdf`
      : `${envBrochure || 'https://admin.hutechsolutions.ai'}/Nabhira_Careers_Brochure.pdf`; 

    await sendEmail({
      to: email,
      fromName: `${emailFromName} Talent Team`,
      smtpConfig: resolved.careersSmtp,
      subject: `Your ${resolvedCompanyName} Careers Brochure`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
          <h2 style="color: #11253e;">Hello ${name},</h2>
          <p>Thank you for your interest in ${resolvedCompanyName}. We are excited to share our 2026 Careers Brochure and Internship Guide with you.</p>
          <div style="margin: 30px 0; text-align: center;">
            <a href="${brochureLink}" style="background-color: #f99d1c; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold; font-size: 14px; text-transform: uppercase; letter-spacing: 1px;">Download Your Brochure</a>
          </div>
          <p>At ${resolvedCompanyName}, we believe in architecting the future with precision and integrity. We look forward to seeing the impact you'll make.</p>
          <hr style="border: 0; border-top: 1px solid #eee; margin: 30px 0;" />
          <p style="font-size: 12px; color: #999;">This is an automated message from ${resolvedCompanyName} Talent Team.</p>
        </div>
      `
    });

    // 2. Trigger automated notification email to Admin
    const rawAdminUrl = process.env.ADMIN_URL || 'https://admin.hutechsolutions.ai';
    const adminUrl = rawAdminUrl.replace(/admin\.hutechsolutions\.in/g, 'admin.hutechsolutions.ai');
    const adminLink = `${adminUrl}/admin/dashboard/career-mails`;

    await sendEmail({
      to: resolved.careersNotificationEmail,
      fromName: `${resolvedCompanyName} Admin Portal`,
      smtpConfig: resolved.careersSmtp,
      subject: `[${resolvedCompanyName}] New Careers Brochure Request: ${email}`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
          <h2 style="color: #11253e; border-bottom: 2px solid #f99d1c; padding-bottom: 10px;">New Careers Brochure Request Received</h2>
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase; width: 120px;">Name</td>
              <td style="padding: 10px; color: #11253e; font-weight: bold;">${name || 'Applicant'}</td>
            </tr>
            <tr style="background-color: #f9f9f9;">
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Email</td>
              <td style="padding: 10px; color: #11253e;"><a href="mailto:${email}">${email}</a></td>
            </tr>
            <tr>
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Page Title</td>
              <td style="padding: 10px; color: #11253e;">${pageTitle || 'N/A'}</td>
            </tr>
            <tr style="background-color: #f9f9f9;">
              <td style="padding: 10px; color: #999; font-size: 12px; text-transform: uppercase;">Page URL</td>
              <td style="padding: 10px; color: #11253e;"><a href="${pageUrl || '#'}" style="color: #f99d1c;">${pageUrl || 'N/A'}</a></td>
            </tr>
          </table>
          <div style="margin-top: 25px; text-align: center;">
            <a href="${adminLink}" style="background-color: #11253e; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; font-weight: bold; font-size: 13px;">View in Admin Portal</a>
          </div>
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 11px; color: #aaa; text-align: center;">Automated notification sent to ${resolved.careersNotificationEmail}</p>
        </div>
      `
    });

    res.json({ success: true, message: "Brochure link sent to your email!" });
  } catch (error) {
    console.error("Brochure error:", error);
    res.status(500).json({ success: false, message: "Server error during brochure request" });
  }
};

// GET ALL APPLICATIONS (with tenant & website isolation)
exports.getAllApplications = async (req, res) => {
  try {
    const filterRes = await resolveHierarchyAndScopeFilter(req, res);
    if (!filterRes.success) return;
    const filter = filterRes.filter;
    
    const applications = await Career.find(filter)
      .populate('companyId', 'name slug')
      .populate('websiteId', 'name slug url')
      .sort({ appliedAt: -1 })
      .lean();

    res.json({ success: true, count: applications.length, applications });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ success: false, message: "Server error fetching applications" });
  }
};

// GET SINGLE APPLICATION (same tenant isolation as the list)
exports.getApplicationById = async (req, res) => {
  try {
    const filterRes = await resolveHierarchyAndScopeFilter(req, res);
    if (!filterRes.success) return;

    const application = await Career.findOne({ $and: [{ _id: req.params.id }, filterRes.filter] })
      .populate('companyId', 'name slug')
      .lean();
    if (!application) {
      return res.status(404).json({ success: false, message: "Application not found" });
    }
    res.json({ success: true, application });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ success: false, message: "Server error fetching application" });
  }
};


// AI ANALYSIS: resume vs job description (same tenant isolation as the list)
exports.analyzeApplication = async (req, res) => {
  try {
    const filterRes = await resolveHierarchyAndScopeFilter(req, res);
    if (!filterRes.success) return;

    const application = await Career.findOne({ $and: [{ _id: req.params.id }, filterRes.filter] }).lean();
    if (!application) {
      return res.status(404).json({ success: false, message: "Application not found" });
    }

    const analysis = await analyzeResume(application, req.body?.jobSlug);
    res.json({ success: true, analysis });
  } catch (error) {
    if (error instanceof AnalysisError) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Analysis error:", error);
    res.status(500).json({ success: false, message: "Server error analysing application" });
  }
};
