const User = require('../models/userModel');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const otplib = require('otplib');
const qrcode = require('qrcode');
const { sendEmail } = require('../utils/emailUtil');
const { encrypt } = require('../utils/cryptoUtil');
const { generateEmbedDetails } = require('../utils/embedUtil');

const SECRET = process.env.JWT_SECRET || "mysecretkey";
const MFA_SECRET = process.env.MFA_JWT_SECRET || "mfatempsecretkey";

const Company = require('../models/companyModel');
const Website = require('../models/websiteModel');

const isValidBase32Secret = (secret) =>
  typeof secret === 'string' && /^[A-Z2-7]{16,}=*$/i.test(secret.trim());

async function getOrCreateMfaSetupQr(user) {
  let secret = user.mfaSecret;
  if (!isValidBase32Secret(secret)) {
    secret = otplib.generateSecret();
    user.mfaSecret = secret;
    await user.save();
  }
  const service = process.env.MFA_SERVICE_NAME || "Hutech Admin";
  const otpauth = `otpauth://totp/${encodeURIComponent(service)}:${encodeURIComponent(user.email)}?secret=${secret}&issuer=${encodeURIComponent(service)}`;
  return qrcode.toDataURL(otpauth, { errorCorrectionLevel: 'H', margin: 4, width: 300 });
}

// Helper to resolve unique slug
async function resolveUniqueSlug(base, Model) {
  const slugBase = base
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');

  let slug = slugBase;
  let i = 1;
  while (await Model.exists({ slug })) {
    slug = `${slugBase}-${i++}`;
  }
  return slug;
}

// REGISTER
exports.register = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: "Name, email, and password are required" });
    }

    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({ success: false, message: "User already exists with this email" });
    }

    // Create User without companyId initially (user will set up company after MFA login!)
    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = new User({
      name,
      email: email.toLowerCase(),
      password: hashedPassword,
      role: 'company_admin',
      companyId: null,
      mfaEnabled: false,
      mustChangePassword: false,
    });

    await newUser.save();

    res.json({
      success: true,
      message: "User registered successfully",
      user: {
        _id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        companyId: null
      }
    });
  } catch (error) {
    console.error("Registration error:", error);
    res.status(500).json({ success: false, message: "Server error during registration", details: error.message });
  }
};

// LOGIN (Step 1 of MFA)
exports.login = async (req, res) => {
  try {
    const { email, password, companyId } = req.body;
    const cleanEmail = email ? email.toLowerCase().trim() : '';

    const candidateQuery = { email: cleanEmail };
    if (companyId) {
      candidateQuery.companyId = companyId;
    }

    const matchingUsers = await User.find(candidateQuery);
    if (!matchingUsers || matchingUsers.length === 0) {
      return res.status(400).json({ success: false, message: "Incorrect Email ID or Password" });
    }

    // Support same email existing across different companies by matching password
    // Check platform-level accounts (companyId: null) first when companyId is not specified
    const sortedCandidates = [...matchingUsers].sort((a, b) => {
      if (!a.companyId && b.companyId) return -1;
      if (a.companyId && !b.companyId) return 1;
      return 0;
    });

    let user = null;
    for (const candidate of sortedCandidates) {
      const isMatch = await bcrypt.compare(password, candidate.password);
      if (isMatch) {
        user = candidate;
        break;
      }
    }

    if (!user) {
      return res.status(400).json({ success: false, message: "Incorrect Email ID or Password" });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    // Generate temporary token for MFA/Password step
    console.log("Generating temp MFA token for email:", user.email);
    const mfaToken = jwt.sign({ id: user._id, email: user.email }, MFA_SECRET, { expiresIn: '15m' });

    if (user.mustChangePassword && !user.mfaEnabled) {
      return res.json({
        success: true,
        passwordChangeRequired: true,
        message: "Please set a new permanent password.",
        mfaToken
      });
    }

    if (!user.mfaEnabled || !isValidBase32Secret(user.mfaSecret)) {
      console.log("MFA setup required for user. Generating or reusing setup QR...");
      const qrCodeUrl = await getOrCreateMfaSetupQr(user);

      return res.json({
        success: true,
        mfaSetupRequired: true,
        message: "Scan the QR code with Google Authenticator to setup MFA.",
        mfaToken,
        qrCodeUrl
      });
    }

    console.log("MFA already enabled for user. Proceeding to MFA verification...");

    res.json({
      success: true,
      mfaRequired: true,
      message: "Please enter your Google Authenticator code.",
      mfaToken
    });
  } catch (error) {
    console.error("Login controller CRASH:", error);
    res.status(500).json({ success: false, message: "Server error during login", details: error.message });
  }
};

// SEND EMAIL OTP
exports.sendEmailOtp = async (req, res) => {
  try {
    const { mfaToken, purpose } = req.body;
    if (!mfaToken) {
      return res.status(400).json({ success: false, message: "Token is required" });
    }

    // Decode temp token
    const decoded = jwt.verify(mfaToken, MFA_SECRET);
    const user = await User.findById(decoded.id);

    if (!user) {
      return res.status(400).json({ success: false, message: "User not found" });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    // Generate 6-digit Email OTP
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    user.emailOtp = otpCode;
    await user.save();

    console.log("Sending OTP email to:", user.email);

    let subject = "Your Login Verification Code";
    let title = "Login Verification";
    let message = "Please use the following 6-digit code to complete your login.";

    if (purpose === 'reset_mfa') {
      subject = "Authenticator Reset Verification";
      title = "Authenticator Reset";
      message = "Please use the following 6-digit code to verify your identity and reset your Google Authenticator.";
    }

    try {
      await sendEmail({
        to: user.email,
        subject: subject,
        html: `
          <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 40px auto; padding: 40px; border: 1px solid #e0e0e0; border-radius: 16px; text-align: center; box-shadow: 0 4px 24px rgba(0,0,0,0.05); color: #11253e;">
            <h1 style="font-size: 24px; font-weight: 700; margin-bottom: 8px;">${title}</h1>
            <p style="color: #64748b; font-size: 16px; margin-bottom: 32px;">${message}</p>
            
            <div style="background: #f8fafc; padding: 24px; border-radius: 12px; margin-bottom: 32px;">
              <div style="font-family: monospace; font-size: 32px; font-weight: 700; color: #f99d1c; letter-spacing: 8px;">
                ${otpCode}
              </div>
            </div>
            
            <p style="color: #64748b; font-size: 14px;">This code will expire in 15 minutes.</p>
            <hr style="border: 0; border-top: 1px solid #f1f5f9; margin: 32px 0;" />
            <p style="font-size: 11px; color: #94a3b8; font-weight: 600; text-transform: uppercase; letter-spacing: 0.2em;">SahajCRM Admin Security Layer</p>
          </div>
        `
      });
      res.json({ success: true, message: "Email OTP sent successfully" });
    } catch (emailErr) {
      console.warn("⚠️ Email delivery failed:", emailErr.message);
      res.status(500).json({ success: false, message: "Failed to send email OTP" });
    }
  } catch (error) {
    console.error("sendEmailOtp CRASH:", error);
    res.status(500).json({ success: false, message: "Server error", details: error.message });
  }
};

// RESET MFA QR CODE
exports.resetMfaQr = async (req, res) => {
  try {
    const { mfaToken, otp } = req.body;
    if (!mfaToken || !otp) {
      return res.status(400).json({ success: false, message: "Token and OTP are required" });
    }

    // Decode temp token
    const decoded = jwt.verify(mfaToken, MFA_SECRET);
    const user = await User.findById(decoded.id);

    if (!user) {
      return res.status(400).json({ success: false, message: "User not found" });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    const cleanOtp = String(otp).trim();
    if (!user.emailOtp || cleanOtp !== user.emailOtp) {
      return res.status(400).json({ success: false, message: "Invalid Email OTP" });
    }

    // Clear the OTP so it can't be reused
    user.emailOtp = "";

    // Generate new MFA Secret
    console.log("Generating new MFA secret for:", user.email);
    const secret = otplib.generateSecret();
    const service = process.env.MFA_SERVICE_NAME || "Hutech Admin";
    const otpauth = `otpauth://totp/${encodeURIComponent(service)}:${encodeURIComponent(user.email)}?secret=${secret}&issuer=${encodeURIComponent(service)}`;
    const qrCodeUrl = await qrcode.toDataURL(otpauth, { errorCorrectionLevel: 'H', margin: 4, width: 300 });
    
    user.mfaSecret = secret;
    user.mfaEnabled = true;
    await user.save();

    const qrCodeHtml = `
      <div style="background: #f8fafc; padding: 32px; border-radius: 12px; margin-bottom: 32px;">
        <h2 style="font-size: 14px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: #11253e; margin-bottom: 16px;">New Google Authenticator QR Code</h2>
        <img src="cid:qrcode" alt="QR Code" style="width: 250px; height: 250px; border-radius: 12px; border: 8px solid white; box-shadow: 0 2px 8px rgba(0,0,0,0.1);" />
        <p style="color: #64748b; font-size: 14px; margin-top: 16px;">Scan this new code with Google Authenticator.</p>
      </div>
      <div style="background: #f8fafc; padding: 24px; border-radius: 12px; margin-bottom: 32px;">
        <h2 style="font-size: 14px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: #11253e; margin-bottom: 12px;">Manual Setup Key</h2>
        <div style="font-family: monospace; font-size: 20px; font-weight: 700; color: #f99d1c; padding: 12px; background: white; border: 1px dashed #cbd5e1; border-radius: 8px; display: inline-block; letter-spacing: 4px;">
          ${secret}
        </div>
      </div>
    `;

    try {
      await sendEmail({
        to: user.email,
        subject: "Your New Google Authenticator QR Code",
        html: `
          <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 40px auto; padding: 40px; border: 1px solid #e0e0e0; border-radius: 16px; text-align: center; box-shadow: 0 4px 24px rgba(0,0,0,0.05); color: #11253e;">
            <h1 style="font-size: 24px; font-weight: 700; margin-bottom: 8px;">Authenticator Reset</h1>
            <p style="color: #64748b; font-size: 16px; margin-bottom: 32px;">Your Google Authenticator has been successfully reset.</p>
            ${qrCodeHtml}
            <hr style="border: 0; border-top: 1px solid #f1f5f9; margin: 32px 0;" />
            <p style="font-size: 11px; color: #94a3b8; font-weight: 600; text-transform: uppercase; letter-spacing: 0.2em;">SahajCRM Admin Security Layer</p>
          </div>
        `,
        attachments: [
          {
            filename: 'qrcode.png',
            content: qrCodeUrl.split('base64,')[1],
            encoding: 'base64',
            cid: 'qrcode'
          }
        ]
      });
      res.json({ success: true, message: "A new QR Code has been emailed to you." });
    } catch (emailErr) {
      console.warn("⚠️ Email delivery failed:", emailErr.message);
      res.status(500).json({ success: false, message: "Failed to send QR code email." });
    }
  } catch (error) {
    console.error("resetMfaQr CRASH:", error);
    res.status(500).json({ success: false, message: "Server error", details: error.message });
  }
};

// VERIFY MFA (Step 2 of MFA)
exports.verifyMfa = async (req, res) => {
  try {
    const { mfaToken, otp } = req.body;

    if (!mfaToken || !otp) {
      return res.status(400).json({ success: false, message: "Token and OTP are required" });
    }

    // Decode temp token
    const decoded = jwt.verify(mfaToken, MFA_SECRET);
    const user = await User.findById(decoded.id);

    if (!user) {
      return res.status(400).json({ success: false, message: "User not found" });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    const cleanOtp = String(otp).trim();
    
    // Check if it matches Email OTP
    let isValid = (user.emailOtp && cleanOtp === user.emailOtp);
    
    // Check if it matches Google Authenticator (TOTP)
    if (!isValid && user.mfaSecret) {
      try {
        const verifyResult = await otplib.verify({ token: cleanOtp, secret: user.mfaSecret, epochTolerance: 30 });
        isValid = Boolean(verifyResult && verifyResult.valid);
      } catch (err) {
        // If mfaSecret is malformed (e.g. from earlier Email OTP experiment), otplib throws an error.
        console.warn("otplib verify error (likely malformed secret):", err.message);
      }
    }
    
    if (!isValid) {
      return res.status(400).json({ success: false, message: "Invalid Authenticator or OTP code" });
    }

    // Clear the Email OTP so it can't be reused
    user.emailOtp = "";

    // Mark MFA active and user active upon successful verification
    user.mfaEnabled = true;
    user.lastLoginAt = new Date();
    if (user.status === 'pending' || user.status === 'invited' || !user.inviteAccepted) {
      user.status = 'active';
      user.inviteAccepted = true;
    }
    await user.save();

    if (decoded.purpose === 'forgot_password') {
      user.mustChangePassword = true;
      await user.save();
    }

    let companySlug = null;
    if (user.companyId) {
      const company = await Company.findById(user.companyId);
      if (company) {
        companySlug = company.slug;
      }
    }

    // Generate real access token with role and companyId for tenant isolation
    const token = jwt.sign(
      {
        id: user._id,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
        companySlug,
      },
      SECRET,
      { expiresIn: "24h" }
    );

    res.json({
      success: true,
      message: "Login successful",
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
        companySlug: companySlug,
        mustChangePassword: user.mustChangePassword || false,
        needsCompanySetup: !user.companyId && !['superadmin', 'super_user', 'super_editor', 'super_viewer'].includes(user.role)
      }
    });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: "Login session expired. Please log in again." });
    }
    console.error("MFA Verify error:", error);
    res.status(500).json({ success: false, message: "Server error during verification", details: error.message });
  }
};

// CHANGE / UPDATE PASSWORD
exports.changePassword = async (req, res) => {
  try {
    const { newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: "New password must be at least 6 characters long." });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    user.password = hashedPassword;
    user.mustChangePassword = false;
    user.setupToken = null;
    user.setupTokenExpires = null;
    if (user.mfaEnabled) {
      user.status = 'active';
      user.inviteAccepted = true;
    }
    await user.save();

    res.json({ success: true, message: "Password updated successfully" });
  } catch (error) {
    console.error("Password update error:", error);
    res.status(500).json({ success: false, message: "Server error updating password" });
  }
};

// CHANGE PASSWORD TEMP (Before MFA Setup)
exports.changePasswordTemp = async (req, res) => {
  try {
    const { mfaToken, newPassword } = req.body;
    if (!mfaToken || !newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: "Invalid request or password too short." });
    }

    const decoded = jwt.verify(mfaToken, MFA_SECRET);
    const user = await User.findById(decoded.id);

    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    user.password = hashedPassword;
    user.mustChangePassword = false;
    user.setupToken = null;
    user.setupTokenExpires = null;
    if (user.mfaEnabled) {
      user.status = 'active';
      user.inviteAccepted = true;
    }

    await user.save();

    let qrCodeUrl = null;
    if (!user.mfaEnabled || !isValidBase32Secret(user.mfaSecret)) {
      qrCodeUrl = await getOrCreateMfaSetupQr(user);
    }

    res.json({ 
      success: true, 
      mfaSetupRequired: Boolean(qrCodeUrl),
      mfaRequired: !qrCodeUrl,
      qrCodeUrl,
      mfaToken
    });
  } catch (error) {
    console.error("Temp password update error:", error);
    res.status(500).json({ success: false, message: "Server error updating password" });
  }
};

// SETUP COMPANY & WEBSITE AFTER MFA
exports.setupCompany = async (req, res) => {
  try {
    const {
      companyName,
      title,
      siteTitle,
      siteName,
      websiteTitle,
      siteUrl,
      adminEmail,
      fromEmailName,
      careersNotificationEmail,
      salesNotificationEmail,
      contactNotificationEmail,
      adminSmtp
    } = req.body;

    if (!companyName || !companyName.trim()) {
      return res.status(400).json({ success: false, message: "Company name is required." });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    const finalAdminEmail = adminEmail?.trim().toLowerCase() || user.email;
    const finalFromEmailName = fromEmailName?.trim() || companyName.trim();
    const finalCareersEmail = careersNotificationEmail?.trim().toLowerCase() || finalAdminEmail;
    const finalSalesEmail = salesNotificationEmail?.trim().toLowerCase() || finalAdminEmail;
    const finalContactEmail = contactNotificationEmail?.trim().toLowerCase() || finalAdminEmail;

    // Build Smtp payload if provided
    let smtpPayload = undefined;
    if (adminSmtp && (adminSmtp.user || adminSmtp.host)) {
      smtpPayload = {
        host: adminSmtp.host?.trim() || undefined,
        port: adminSmtp.port ? Number(adminSmtp.port) : 587,
        user: adminSmtp.user?.trim() || undefined,
        pass: adminSmtp.pass ? encrypt(adminSmtp.pass) : undefined,
        secure: Boolean(adminSmtp.secure),
      };
    }

    // Create Company
    const companySlug = await resolveUniqueSlug(companyName, Company);
    const company = await Company.create({
      name: companyName.trim(),
      slug: companySlug,
      adminEmail: finalAdminEmail,
      fromEmailName: finalFromEmailName,
      careersNotificationEmail: finalCareersEmail,
      salesNotificationEmail: finalSalesEmail,
      contactNotificationEmail: finalContactEmail,
      adminSmtp: smtpPayload,
      isActive: true,
    });

    // Create Website if URL or title provided, or create default website for the company
    let website = null;
    const finalSiteTitle = (siteTitle || title || websiteTitle || siteName || '').trim();
    let siteDisplayName = finalSiteTitle;
    if (!siteDisplayName && siteUrl) {
      siteDisplayName = siteUrl.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0];
    }
    if (!siteDisplayName) {
      siteDisplayName = `${companyName.trim()} Website`;
    }

    const websiteSlug = await resolveUniqueSlug(siteDisplayName, Website);
    website = await Website.create({
      name: siteDisplayName,
      title: finalSiteTitle || siteDisplayName,
      slug: websiteSlug,
      url: siteUrl ? siteUrl.trim() : '',
      companyId: company._id,
      smtpConfig: smtpPayload,
      isActive: true,
    });

    // Update User
    user.companyId = company._id;
    user.role = 'company_admin';
    await user.save();

    const token = jwt.sign(
      {
        id: user._id,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
      },
      SECRET,
      { expiresIn: '1d' }
    );

    const embed = generateEmbedDetails(website.slug, req);

    // Send Onboarding Welcome Email with Embed Snippet
    if (finalAdminEmail) {
      try {
        await sendEmail({
          to: finalAdminEmail,
          fromName: `SahajCRM`,
          smtpConfig: null,
          subject: `Welcome to SahajCRM — ${company.name} Embed Code & Login`,
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 40px auto; padding: 40px; border: 1px solid #e0e0e0; border-radius: 16px; color: #11253e;">
              <h2 style="font-size: 22px; font-weight: 700; margin-bottom: 12px;">Organization Setup Complete</h2>
              <p style="color: #64748b; font-size: 15px; margin-bottom: 24px;">Your organization portal for <strong>${company.name}</strong> is live.</p>

              <div style="background: #0f172a; padding: 20px; border-radius: 12px; margin-bottom: 24px; color: #38bdf8; font-family: monospace; font-size: 13px;">
                ${embed.embedCode.replace(/</g, '&lt;').replace(/>/g, '&gt;')}
              </div>

              <p style="color: #64748b; font-size: 13px; margin-bottom: 24px;">
                Paste this script before the closing &lt;/body&gt; tag on your website to begin capturing leads automatically.
                <br/><br/>
                <a href="${embed.installationInstructions.documentationUrl}?slug=${website.slug}" style="color: #f99d1c; font-weight: bold; text-decoration: none;">View Complete Installation Guide &rarr;</a>
              </p>
            </div>
          `
        });
      } catch (emailErr) {
        console.warn("Welcome email notification warning:", emailErr.message);
      }
    }

    res.json({
      success: true,
      message: "Company setup complete",
      token,
      company,
      website,
      embed,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
        companySlug: company.slug,
        needsCompanySetup: false
      }
    });
  } catch (error) {
    console.error("Setup company error:", error);
    res.status(500).json({ success: false, message: "Server error setting up company", details: error.message });
  }
};

// FORGOT PASSWORD
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }

    const cleanEmail = email.toLowerCase().trim();
    const candidates = await User.find({ email: cleanEmail });
    const user = candidates.find(u => !u.companyId) || candidates.find(u => u.mfaEnabled) || candidates[0];
    if (!user) {
      // Return success anyway to prevent email enumeration
      return res.json({ success: true, mfaRequired: true, message: "If this email is registered, please authenticate to reset your password.", mfaEnabled: false });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    const mfaToken = jwt.sign({ id: user._id, email: user.email, purpose: 'forgot_password' }, MFA_SECRET, { expiresIn: '15m' });

    res.json({
      success: true,
      mfaRequired: true,
      message: "Please authenticate to reset your password.",
      mfaToken,
      mfaEnabled: user.mfaEnabled
    });
  } catch (error) {
    console.error("Forgot password error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// SETUP PASSWORD VIA INVITE / RESET LINK TOKEN
exports.setupPasswordWithToken = async (req, res) => {
  try {
    const { email, setupToken, newPassword } = req.body;
    if (!email || !setupToken || !newPassword || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Valid email, setup token, and password (at least 6 characters) are required."
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    const user = await User.findOne({
      email: cleanEmail,
      setupToken: String(setupToken).trim(),
      setupTokenExpires: { $gt: new Date() }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: "This password setup link is invalid or has expired. Please log in with your temporary password or ask an admin to resend the invite."
      });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact your administrator."
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    user.password = hashedPassword;
    user.mustChangePassword = false;
    user.setupToken = null;
    user.setupTokenExpires = null;
    if (user.mfaEnabled) {
      user.status = 'active';
      user.inviteAccepted = true;
    }
    await user.save();

    const mfaToken = jwt.sign({ id: user._id, email: user.email }, MFA_SECRET, { expiresIn: '15m' });

    let qrCodeUrl = null;
    if (!user.mfaEnabled || !isValidBase32Secret(user.mfaSecret)) {
      qrCodeUrl = await getOrCreateMfaSetupQr(user);
    }

    res.json({
      success: true,
      mfaSetupRequired: Boolean(qrCodeUrl),
      mfaRequired: !qrCodeUrl,
      qrCodeUrl,
      mfaToken,
      message: qrCodeUrl
        ? "Password set! Scan the QR code with Google Authenticator to complete setup."
        : "Password updated! Please enter your verification code to log in."
    });
  } catch (error) {
    console.error("Setup password token error:", error);
    res.status(500).json({ success: false, message: "Server error setting password" });
  }
};