import nodemailer from "nodemailer";
import { config } from "../config.js";
import { ApiError } from "../utils/api.js";

let transporter = null;
let lastTransporterKey = null;

export function getTransporter() {
  const mailConfig = config.mail;
  if (!mailConfig.host || !mailConfig.user || !mailConfig.password) {
    console.warn("[Nodemailer] Incomplete SMTP settings in .env:", {
      host: mailConfig.host || "(missing)",
      user: mailConfig.user || "(missing)",
      password: mailConfig.password ? "(set)" : "(missing)"
    });
    return null;
  }

  const currentKey = `${mailConfig.host}:${mailConfig.port}:${mailConfig.secure}:${mailConfig.user}:${mailConfig.password}`;
  if (!transporter || lastTransporterKey !== currentKey) {
    console.info(`[Nodemailer] Initializing SMTP transporter: ${mailConfig.user} via ${mailConfig.host}:${mailConfig.port} (secure=${mailConfig.secure})`);
    transporter = nodemailer.createTransport({
      host: mailConfig.host,
      port: mailConfig.port,
      secure: mailConfig.secure,
      auth: {
        user: mailConfig.user,
        pass: mailConfig.password
      },
      tls: {
        rejectUnauthorized: false
      }
    });
    lastTransporterKey = currentKey;
  }
  return transporter;
}

async function dispatchEmail(mailOptions, recipient) {
  const resendApiKey = process.env.RESEND_API_KEY;
  if (resendApiKey) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: mailOptions.from,
        to: [recipient],
        subject: mailOptions.subject,
        text: mailOptions.text,
        html: mailOptions.html
      })
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.message || `Resend request failed with status ${response.status}.`);
    }
    return { messageId: result.id };
  }

  const transport = getTransporter();
  if (!transport) {
    throw new ApiError(500, "Email is not configured. Set RESEND_API_KEY or configure SMTP_HOST, SMTP_USER, and SMTP_PASSWORD.");
  }
  return transport.sendMail(mailOptions);
}

async function dispatchVerificationWithMailjet({ toEmail, subject, html }) {
  const senderEmail = process.env.MAILJET_SENDER_EMAIL;
  if (!senderEmail) {
    throw new ApiError(500, "MAILJET_SENDER_EMAIL is required when Mailjet credentials are configured.");
  }

  const credentials = Buffer.from(
    `${process.env.MAILJET_API_KEY}:${process.env.MAILJET_SECRET_KEY}`
  ).toString("base64");
  const response = await fetch("https://api.mailjet.com/v3.1/send", {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      Messages: [{
        From: {
          Email: senderEmail,
          Name: "Mangao's Water Refilling Station"
        },
        To: [{ Email: toEmail }],
        Subject: subject,
        HTMLPart: html
      }]
    })
  });
  const result = await response.json();
  if (!response.ok) {
    const message = result.Messages?.[0]?.Errors?.[0]?.ErrorMessage;
    throw new Error(message || `Mailjet request failed with status ${response.status}.`);
  }
  return { messageId: result.Messages?.[0]?.To?.[0]?.MessageID };
}

export async function sendVerificationCode({ email, fullName, code }) {
  if (!email || typeof email !== "string") {
    throw new ApiError(400, "Recipient email address is required.");
  }
  const recipient = email.trim().toLowerCase();

  // Sender address: uses process.env.MAIL_FROM or process.env.SMTP_USER dynamically
  const fromAddress = process.env.MAIL_FROM || (process.env.SMTP_USER ? `"Mangao's Water Refilling Station" <${process.env.SMTP_USER}>` : config.mail.from);

  const mailOptions = {
    from: fromAddress,
    to: recipient,
    subject: `${code} is your Mangao's Water Refilling Station verification code`,
    text: `Hello ${fullName || "Customer"},\n\nYour 6-digit verification code is: ${code}\n\nThis code will expire in 10 minutes.\n\nIf you did not register for an account at Mangao's Water Refilling Station, please ignore this email.`,
    html: `
      <div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;max-width:520px;margin:auto;padding:28px;background:#ffffff;border:1px solid #ddecfa;border-radius:14px;color:#1e3a4e">
        <div style="text-align:center;margin-bottom:20px">
          <h2 style="color:#0e4368;margin:0;font-size:22px">Mangao's Water Refilling Station</h2>
          <p style="color:#557e9b;font-size:14px;margin-top:4px">Fresh & Purified Drinking Water</p>
        </div>
        <p style="font-size:15px;line-height:1.5">Hello <b>${fullName || "Customer"}</b>,</p>
        <p style="font-size:15px;line-height:1.5">Thank you for registering. Here is your 6-digit account verification code:</p>
        <div style="text-align:center;margin:28px 0">
          <span style="display:inline-block;padding:12px 28px;background:#edf7fc;color:#0e4368;font-size:32px;font-weight:800;letter-spacing:6px;border-radius:10px;border:1.5px dashed #0284c7">
            ${code}
          </span>
        </div>
        <p style="font-size:13px;color:#6c8a9f">This verification code expires in 10 minutes. If you did not sign up for Mangao's Water Refilling Station, please disregard this email.</p>
        <hr style="border:none;border-top:1px solid #e1eff8;margin:24px 0" />
        <p style="font-size:12px;color:#8ba5b8;text-align:center">Barangay Commonwealth, Quezon City • Contact: 09995184557</p>
      </div>
    `
  };

  try {
    const useMailjet = process.env.MAILJET_API_KEY && process.env.MAILJET_SECRET_KEY;
    const sender = useMailjet ? process.env.MAILJET_SENDER_EMAIL : fromAddress;
    console.info(`[Email] Dispatching verification email -> TO: ${recipient} | FROM: ${sender}`);
    const info = useMailjet
      ? await dispatchVerificationWithMailjet({
        toEmail: recipient,
        subject: mailOptions.subject,
        html: mailOptions.html
      })
      : await dispatchEmail(mailOptions, recipient);
    console.info(`[Email Success] Verification email successfully sent to ${recipient}. MessageId: ${info.messageId}`);
    return info;
  } catch (error) {
    console.error(`[Email Error] Exact error while sending verification email to ${recipient}:`, error);
    throw new ApiError(500, `Failed to send verification email to ${recipient}: ${error.message}`);
  }
}

export async function sendPasswordResetCode({ email, fullName, code }) {
  if (!email || typeof email !== "string") {
    throw new ApiError(400, "Recipient email address is required.");
  }
  const recipient = email.trim().toLowerCase();

  // Sender address: uses process.env.MAIL_FROM or process.env.SMTP_USER dynamically
  const fromAddress = process.env.MAIL_FROM || (process.env.SMTP_USER ? `"Mangao's Water Refilling Station" <${process.env.SMTP_USER}>` : config.mail.from);

  const mailOptions = {
    from: fromAddress,
    to: recipient,
    subject: `${code} is your MWRS Password Reset Code`,
    text: `Hello ${fullName || "Customer"},\n\nYour 6-digit password reset code is: ${code}\n\nIt expires in 10 minutes. If you did not request a password reset, please secure your account immediately.`,
    html: `
      <div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;max-width:520px;margin:auto;padding:28px;background:#ffffff;border:1px solid #ddecfa;border-radius:14px;color:#1e3a4e">
        <div style="text-align:center;margin-bottom:20px">
          <h2 style="color:#0e4368;margin:0;font-size:22px">Mangao's Water Refilling Station</h2>
          <p style="color:#557e9b;font-size:14px;margin-top:4px">Password Reset Request</p>
        </div>
        <p style="font-size:15px;line-height:1.5">Hello <b>${fullName || "Customer"}</b>,</p>
        <p style="font-size:15px;line-height:1.5">Here is your 6-digit verification code to reset your password:</p>
        <div style="text-align:center;margin:28px 0">
          <span style="display:inline-block;padding:12px 28px;background:#edf7fc;color:#0e4368;font-size:32px;font-weight:800;letter-spacing:6px;border-radius:10px;border:1.5px dashed #0284c7">
            ${code}
          </span>
        </div>
        <p style="font-size:13px;color:#6c8a9f">This code expires in 10 minutes. If you did not request a password reset, please secure your account.</p>
      </div>
    `
  };

  try {
    console.info(`[Email] Dispatching password reset email -> TO: ${recipient} | FROM: ${fromAddress}`);
    const info = await dispatchEmail(mailOptions, recipient);
    console.info(`[Email Success] Password reset email successfully sent to ${recipient}. MessageId: ${info.messageId}`);
    return info;
  } catch (error) {
    console.error(`[Email Error] Exact error while sending password reset email to ${recipient}:`, error);
    throw new ApiError(500, `Failed to send password reset email to ${recipient}: ${error.message}`);
  }
}