const User = require('../models/userModel');
const Company = require('../models/companyModel');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { sendEmail } = require('../utils/emailUtil');

// Helper to determine if current user is super user
const isSuper = (role) => ['superadmin', 'super_user', 'super_editor', 'super_viewer'].includes(role);
const isAdminRole = (role) => ['superadmin', 'super_user', 'company_admin'].includes(role);

function buildInviteOrResetEmailHtml({ companyName, name, cleanEmail, roleDisplayName, tempPassword, setupUrl, isReset = false }) {
  const heading = isReset ? `Password Reset for ${companyName}` : `Invitation to Join ${companyName}`;
  const subheading = isReset
    ? 'Use your temporary password or secure setup link to set a new password'
    : 'Accept your invitation to join the SahajCRM Portal';
  const intro = isReset
    ? `An administrator has reset your password for <strong>${companyName}</strong> on SahajCRM.`
    : `You have been invited to join <strong>${companyName}</strong> on SahajCRM as a <strong>${roleDisplayName}</strong>.`;
  const buttonText = isReset ? 'Set New Password &amp; Log In &rarr;' : 'Accept Invitation &amp; Set Password &rarr;';

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 30px auto; padding: 0; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.06); color: #11253e;">
      <div style="background: linear-gradient(135deg, #11253e 0%, #1a385c 100%); padding: 36px 32px; text-align: center; color: #ffffff;">
        <h1 style="margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.5px;">${heading}</h1>
        <p style="margin: 8px 0 0 0; font-size: 14px; color: #94a3b8;">${subheading}</p>
      </div>

      <div style="padding: 32px 32px 24px 32px;">
        <p style="font-size: 16px; line-height: 1.6; margin: 0 0 16px 0; color: #334155;">
          Hello <strong>${name}</strong>,
        </p>
        <p style="font-size: 15px; line-height: 1.6; margin: 0 0 24px 0; color: #475569;">
          ${intro}
        </p>

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px 24px; margin-bottom: 28px;">
          <p style="margin: 0 0 12px 0; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b;">Your Login Credentials</p>
          <div style="font-size: 14px; margin-bottom: 10px;"><strong>Email ID:</strong> <span style="color: #11253e; font-weight: 600;">${cleanEmail}</span></div>
          <div style="font-size: 14px;"><strong>Temporary Password:</strong> <code style="font-family: monospace; font-size: 16px; font-weight: 700; color: #f99d1c; background: #ffffff; padding: 3px 8px; border-radius: 6px; border: 1px solid #e2e8f0;">${tempPassword}</code></div>
        </div>

        <div style="text-align: center; margin-bottom: 28px;">
          <a href="${setupUrl}" style="display: inline-block; background-color: #f99d1c; color: #ffffff; padding: 16px 36px; font-size: 15px; font-weight: 700; text-decoration: none; border-radius: 12px; box-shadow: 0 4px 14px rgba(249, 157, 28, 0.4); text-transform: uppercase; letter-spacing: 0.5px;">
            ${buttonText}
          </a>
        </div>

        <div style="background-color: #f8fafc; border-radius: 12px; padding: 20px 24px; margin-bottom: 28px;">
          <div style="font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b; margin-bottom: 10px;">How to Get Started</div>
          <ol style="margin: 0; padding-left: 20px; font-size: 13px; color: #475569; line-height: 1.8;">
            <li>Click the secure button above to set your permanent password directly, or sign in with your temporary password.</li>
            <li>Complete two-factor verification (scan the QR code with <strong>Google Authenticator</strong> or use Email OTP).</li>
            <li>Access your SahajCRM workspace immediately.</li>
          </ol>
        </div>

        <p style="font-size: 12px; color: #94a3b8; text-align: center; margin: 0;">
          The secure setup link expires in 72 hours.
        </p>
      </div>

      <div style="border-top: 1px solid #f1f5f9; padding: 16px 32px; background-color: #fafafa; text-align: center;">
        <p style="margin: 0; font-size: 11px; color: #94a3b8; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em;">SahajCRM Enterprise Security</p>
      </div>
    </div>
  `;
}

// GET /api/users
exports.getUsers = async (req, res) => {
  try {
    if (req.user.role === 'company_sales') {
      return res.status(403).json({ success: false, message: "Sales employees cannot list organization users." });
    }

    let query = {};
    if (isSuper(req.user.role)) {
      if (req.query.companyId && req.query.companyId !== 'all') {
        if (mongoose.Types.ObjectId.isValid(req.query.companyId)) {
          query.companyId = req.query.companyId;
        } else {
          const comp = await Company.findOne({ slug: req.query.companyId });
          if (comp) query.companyId = comp._id;
        }
      } else if (req.query.all === 'true') {
        // Return all users across platform
      } else {
        query.companyId = null;
      }
    } else {
      query.companyId = req.user.companyId;
    }

    if (req.query.role) {
      query.role = req.query.role;
    }

    const users = await User.find(query).select('-password -mfaSecret -setupToken -emailOtp');
    const usersWithStatus = users.map(u => {
      const userObj = u.toObject();

      // If explicitly marked inactive
      if (userObj.status === 'inactive') {
        userObj.status = 'inactive';
        return userObj;
      }

      // Users who have completed password setup and onboarding are active
      if (!userObj.mustChangePassword && userObj.inviteAccepted) {
        userObj.status = 'active';
        return userObj;
      }

      // Only unaccepted invited users (with mustChangePassword: true and not yet accepted) are pending
      if (userObj.status === 'pending' || userObj.status === 'invited' || !userObj.inviteAccepted || userObj.mustChangePassword) {
        userObj.status = 'pending';
        return userObj;
      }

      userObj.status = userObj.status || 'active';
      return userObj;
    });

    res.json({ success: true, users: usersWithStatus });
  } catch (error) {
    console.error("Fetch users error:", error);
    res.status(500).json({ success: false, message: "Server error fetching users" });
  }
};

// POST /api/users
exports.createUser = async (req, res) => {
  try {
    const { name, email, password, role, companyId, phone, department } = req.body;
    
    // Check if authorized
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: "Not authorized to add collaborators" });
    }

    if (!name || !String(name).trim() || !email || !String(email).trim()) {
      return res.status(400).json({ success: false, message: "Full name and work email are required." });
    }

    // Validate role
    let validRoles = [];
    if (req.user.role === 'superadmin' || req.user.role === 'super_user') {
      validRoles = ['superadmin', 'super_user', 'super_editor', 'super_viewer', 'company_admin', 'company_editor', 'company_viewer', 'company_sales'];
    } else {
      validRoles = ['company_admin', 'company_editor', 'company_viewer', 'company_sales'];
    }

    if (!validRoles.includes(role)) {
      return res.status(400).json({ success: false, message: "Invalid role for this context" });
    }

    // Resolve companyId: company_admin always assigns their own companyId; superadmin can pass companyId
    let targetCompanyId = null;
    let companyName = "Hutech Solutions Platform";
    let companySmtp = null;
    if (role.startsWith('company_')) {
      if (req.user.role === 'superadmin' || req.user.role === 'super_user') {
        if (companyId) {
          if (mongoose.Types.ObjectId.isValid(companyId)) {
            targetCompanyId = companyId;
          } else {
            const comp = await Company.findOne({ slug: companyId });
            if (comp) targetCompanyId = comp._id;
          }
        }
      } else {
        targetCompanyId = req.user.companyId;
      }

      if (role === 'company_sales' && !targetCompanyId) {
        return res.status(400).json({ success: false, message: "Company is required for Sales employees." });
      }
    }

    if (targetCompanyId) {
      const comp = await Company.findById(targetCompanyId);
      if (comp) {
        companyName = comp.name;
        companySmtp = comp.adminSmtp;
      }
    }

    // Check if user already exists in the SAME company
    const cleanEmail = email.toLowerCase().trim();
    const existingUser = await User.findOne({ email: cleanEmail, companyId: targetCompanyId });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: targetCompanyId
          ? `User with email '${cleanEmail}' already exists in this company.`
          : `Platform user with email '${cleanEmail}' already exists.`
      });
    }

    // 1. Generate temporary password & secure setup link token
    const tempPassword = password || crypto.randomBytes(5).toString('hex');
    const hashedPassword = await bcrypt.hash(tempPassword, 10);
    const setupToken = crypto.randomBytes(24).toString('hex');
    const setupTokenExpires = new Date(Date.now() + 72 * 60 * 60 * 1000);

    // 2. Save new user with pending status until invitation is accepted
    const newUser = new User({
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
      role,
      phone: phone ? String(phone).trim() : '',
      department: department ? String(department).trim() : '',
      companyId: targetCompanyId,
      mfaSecret: null,
      mfaEnabled: false,
      status: 'pending',
      inviteAccepted: false,
      mustChangePassword: true,
      setupToken,
      setupTokenExpires,
    });

    await newUser.save();
    
    // 3. Construct invitation email with temporary password and password setup link
    const rawAdminUrl = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'https://admin.hutechsolutions.ai';
    const loginUrl = `${rawAdminUrl.replace(/admin\.hutechsolutions\.in/g, 'admin.hutechsolutions.ai')}/login`;
    const setupUrl = `${loginUrl}?email=${encodeURIComponent(cleanEmail)}&setupToken=${setupToken}&action=accept-invite`;
    const roleDisplayName = role === 'company_admin' ? 'Company Administrator'
      : role === 'company_editor' ? 'Content Editor'
      : role === 'company_viewer' ? 'Viewer (Read-Only)'
      : role === 'company_sales' ? 'Sales Representative'
      : role === 'superadmin' ? 'Super Admin'
      : role === 'super_user' ? 'Super User'
      : role === 'super_editor' ? 'Platform Editor'
      : 'Platform Viewer';

    const html = buildInviteOrResetEmailHtml({
      companyName,
      name: name.trim(),
      cleanEmail,
      roleDisplayName,
      tempPassword,
      setupUrl,
      isReset: false
    });

    try {
      await sendEmail({
        to: cleanEmail,
        fromName: companyName,
        smtpConfig: companySmtp,
        subject: `Invitation to Join ${companyName} — Accept Invite & Set Up Account`,
        html
      });
    } catch (emailErr) {
      console.warn("⚠️ Invitation email delivery warning:", emailErr.message);
    }

    const userToReturn = newUser.toObject();
    delete userToReturn.password;
    delete userToReturn.mfaSecret;
    delete userToReturn.setupToken;
    delete userToReturn.emailOtp;

    res.json({ success: true, message: "User added successfully. Invitation sent via email (status: Pending)", user: userToReturn });
  } catch (error) {
    console.error("Create user error:", error);
    res.status(500).json({ success: false, message: "Server error adding collaborator" });
  }
};

// PUT /api/users/:id
exports.updateUser = async (req, res) => {
  try {
    const { name, email, role, status, phone, department } = req.body;
    
    // Check if authorized
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: "Not authorized to edit users" });
    }

    const userToEdit = await User.findById(req.params.id);
    if (!userToEdit) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    // Tenant isolation:
    // Superadmin has global privilege to manage any user.
    // Company admin can only manage users within their own company.
    if (!isSuper(req.user.role)) {
      if (String(userToEdit.companyId) !== String(req.user.companyId)) {
        return res.status(403).json({ success: false, message: "Cannot edit user from another company" });
      }
    }

    // Validate and update role if provided
    if (role) {
      let validRoles = [];
      if (req.user.role === 'superadmin' || req.user.role === 'super_user') {
        validRoles = ['superadmin', 'super_user', 'super_editor', 'super_viewer', 'company_admin', 'company_editor', 'company_viewer', 'company_sales'];
      } else {
        validRoles = ['company_admin', 'company_editor', 'company_viewer', 'company_sales'];
      }

      if (!validRoles.includes(role)) {
        return res.status(400).json({ success: false, message: "Invalid role specified" });
      }
      userToEdit.role = role;
    }

    // Update full name if provided
    if (name && typeof name === 'string' && name.trim()) {
      userToEdit.name = name.trim();
    }

    if (phone !== undefined) {
      userToEdit.phone = String(phone).trim();
    }
    if (department !== undefined) {
      userToEdit.department = String(department).trim();
    }

    // Update email if provided (with company-level uniqueness check)
    if (email && typeof email === 'string' && email.trim()) {
      const cleanEmail = email.toLowerCase().trim();
      if (cleanEmail !== userToEdit.email) {
        const existing = await User.findOne({
          email: cleanEmail,
          companyId: userToEdit.companyId,
          _id: { $ne: userToEdit._id }
        });
        if (existing) {
          return res.status(400).json({
            success: false,
            message: userToEdit.companyId
              ? `Another user with email '${cleanEmail}' already exists in this company.`
              : `Another platform user with email '${cleanEmail}' already exists.`
          });
        }
        userToEdit.email = cleanEmail;
      }
    }

    // Update status if provided
    if (status) {
      if (!['active', 'inactive', 'pending', 'invited'].includes(status)) {
        return res.status(400).json({ success: false, message: "Invalid status value" });
      }
      if (String(userToEdit._id) === String(req.user.id) && status === 'inactive') {
        return res.status(400).json({ success: false, message: "Cannot deactivate your own account" });
      }
      userToEdit.status = status;
      if (status === 'active') {
        userToEdit.inviteAccepted = true;
      }
    }

    await userToEdit.save();

    const userToReturn = userToEdit.toObject();
    delete userToReturn.password;
    delete userToReturn.mfaSecret;
    delete userToReturn.setupToken;
    delete userToReturn.emailOtp;

    res.json({ success: true, message: "User updated successfully", user: userToReturn });
  } catch (error) {
    console.error("Update user error:", error);
    res.status(500).json({ success: false, message: "Server error updating user", details: error.message });
  }
};

// PUT /api/users/:id/password
exports.changeUserPassword = async (req, res) => {
  try {
    const { newPassword, generateAndSend, sendNotification } = req.body;

    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: "Not authorized to reset passwords" });
    }

    const userToEdit = await User.findById(req.params.id);
    if (!userToEdit) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    // Tenant check
    if (!isSuper(req.user.role)) {
      if (String(userToEdit.companyId) !== String(req.user.companyId)) {
        return res.status(403).json({ success: false, message: "Cannot edit user from another company" });
      }
    }

    let plainTempPassword = null;
    if (generateAndSend) {
      plainTempPassword = crypto.randomBytes(5).toString('hex');
      const setupToken = crypto.randomBytes(24).toString('hex');
      userToEdit.password = await bcrypt.hash(plainTempPassword, 10);
      userToEdit.mustChangePassword = true;
      userToEdit.setupToken = setupToken;
      userToEdit.setupTokenExpires = new Date(Date.now() + 72 * 60 * 60 * 1000);
      await userToEdit.save();

      let companyName = "SahajCRM";
      let companySmtp = null;
      if (userToEdit.companyId) {
        const comp = await Company.findById(userToEdit.companyId);
        if (comp) {
          companyName = comp.name;
          companySmtp = comp.adminSmtp;
        }
      }

      const rawAdminUrl = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'https://admin.hutechsolutions.ai';
      const loginUrl = `${rawAdminUrl.replace(/admin\.hutechsolutions\.in/g, 'admin.hutechsolutions.ai')}/login`;
      const setupUrl = `${loginUrl}?email=${encodeURIComponent(userToEdit.email)}&setupToken=${setupToken}&action=reset-password`;

      const html = buildInviteOrResetEmailHtml({
        companyName,
        name: userToEdit.name,
        cleanEmail: userToEdit.email,
        roleDisplayName: userToEdit.role === 'company_sales' ? 'Sales Representative' : userToEdit.role,
        tempPassword: plainTempPassword,
        setupUrl,
        isReset: true
      });

      try {
        await sendEmail({
          to: userToEdit.email,
          fromName: companyName,
          smtpConfig: companySmtp,
          subject: `${companyName} — Your Password Has Been Reset`,
          html
        });
      } catch (emailErr) {
        console.warn("⚠️ Password reset email warning:", emailErr.message);
      }

      return res.json({
        success: true,
        message: `New temporary password generated and emailed to ${userToEdit.email}.`
      });
    }

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: "New password must be at least 6 characters long" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    userToEdit.password = hashedPassword;
    userToEdit.mustChangePassword = false;
    userToEdit.setupToken = null;
    userToEdit.setupTokenExpires = null;
    await userToEdit.save();

    if (sendNotification) {
      let companyName = "SahajCRM";
      let companySmtp = null;
      if (userToEdit.companyId) {
        const comp = await Company.findById(userToEdit.companyId);
        if (comp) {
          companyName = comp.name;
          companySmtp = comp.adminSmtp;
        }
      }
      const rawAdminUrl = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'https://admin.hutechsolutions.ai';
      const loginUrl = `${rawAdminUrl.replace(/admin\.hutechsolutions\.in/g, 'admin.hutechsolutions.ai')}/login`;
      try {
        await sendEmail({
          to: userToEdit.email,
          fromName: companyName,
          smtpConfig: companySmtp,
          subject: `${companyName} — Password Updated by Administrator`,
          html: buildInviteOrResetEmailHtml({
            companyName,
            name: userToEdit.name,
            cleanEmail: userToEdit.email,
            roleDisplayName: userToEdit.role,
            tempPassword: newPassword,
            setupUrl: `${loginUrl}?email=${encodeURIComponent(userToEdit.email)}`,
            isReset: true
          })
        });
      } catch (emailErr) {
        console.warn("⚠️ Password update notification warning:", emailErr.message);
      }
    }

    res.json({ success: true, message: "Password updated successfully" });
  } catch (error) {
    console.error("Change user password error:", error);
    res.status(500).json({ success: false, message: "Server error updating password" });
  }
};

// POST /api/users/:id/resend-invite
exports.resendInvitation = async (req, res) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: "Not authorized to resend invitations" });
    }

    const userToInvite = await User.findById(req.params.id);
    if (!userToInvite) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    if (!isSuper(req.user.role) && String(userToInvite.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: "Cannot manage user from another company" });
    }

    const tempPassword = crypto.randomBytes(5).toString('hex');
    const setupToken = crypto.randomBytes(24).toString('hex');
    userToInvite.password = await bcrypt.hash(tempPassword, 10);
    userToInvite.mustChangePassword = true;
    userToInvite.setupToken = setupToken;
    userToInvite.setupTokenExpires = new Date(Date.now() + 72 * 60 * 60 * 1000);
    if (userToInvite.status === 'inactive') {
      userToInvite.status = 'pending';
    }
    await userToInvite.save();

    let companyName = "SahajCRM";
    let companySmtp = null;
    if (userToInvite.companyId) {
      const comp = await Company.findById(userToInvite.companyId);
      if (comp) {
        companyName = comp.name;
        companySmtp = comp.adminSmtp;
      }
    }

    const rawAdminUrl = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'https://admin.hutechsolutions.ai';
    const loginUrl = `${rawAdminUrl.replace(/admin\.hutechsolutions\.in/g, 'admin.hutechsolutions.ai')}/login`;
    const setupUrl = `${loginUrl}?email=${encodeURIComponent(userToInvite.email)}&setupToken=${setupToken}&action=accept-invite`;

    const roleDisplayName = userToInvite.role === 'company_sales' ? 'Sales Representative' : userToInvite.role;
    const html = buildInviteOrResetEmailHtml({
      companyName,
      name: userToInvite.name,
      cleanEmail: userToInvite.email,
      roleDisplayName,
      tempPassword,
      setupUrl,
      isReset: false
    });

    await sendEmail({
      to: userToInvite.email,
      fromName: companyName,
      smtpConfig: companySmtp,
      subject: `Invitation to Join ${companyName} — Accept Invite & Set Up Account`,
      html
    });

    res.json({ success: true, message: `Invitation resent to ${userToInvite.email}.` });
  } catch (error) {
    console.error("Resend invitation error:", error);
    res.status(500).json({ success: false, message: "Server error resending invitation" });
  }
};

// DELETE /api/users/:id
exports.deleteUser = async (req, res) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: "Not authorized to delete collaborators" });
    }

    const userToEdit = await User.findById(req.params.id);
    if (!userToEdit) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    
    if (String(userToEdit._id) === String(req.user.id)) {
      return res.status(400).json({ success: false, message: "Cannot delete yourself" });
    }

    // Ensure company admin can only delete users in their own company; superadmin can delete any
    if (!isSuper(req.user.role)) {
      if (String(userToEdit.companyId) !== String(req.user.companyId)) {
        return res.status(403).json({ success: false, message: "Cannot delete user from another company" });
      }
    }

    await User.findByIdAndDelete(req.params.id);

    res.json({ success: true, message: "Collaborator removed successfully" });
  } catch (error) {
    console.error("Delete user error:", error);
    res.status(500).json({ success: false, message: "Server error removing collaborator" });
  }
};
