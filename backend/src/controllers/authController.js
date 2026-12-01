import crypto from "node:crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { pool, usesJsonStore, withTransaction } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { sendPasswordResetCode, sendVerificationCode } from "../services/email.js";
import { ApiError, ok, requireFields, validateCustomerName, validateCustomerPhone } from "../utils/api.js";

const publicUser = user => {
  if (!user) return null;
  const { password_hash, is_active, ...rest } = user;
  const photo = rest.photo_url || rest.photo || null;
  return {
    ...rest,
    photo_url: photo,
    photo: photo
  };
};
const tokenFor = user => jwt.sign({ role: user.role }, config.jwtSecret, {
  subject: String(user.id), issuer: "mwrs-api", expiresIn: config.jwtExpiresIn
});
const cookieOptions = req => ({
  httpOnly: true, secure: req.secure, sameSite: "lax", path: "/",
  maxAge: 8 * 60 * 60 * 1000
});

const normalizedEmail = value => String(value || "").trim().toLowerCase();
const isGmailAddress = email => /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@gmail\.com$/i.test(email);

async function createEmailVerificationCode(user, recipientEmail) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const codeHash = await bcrypt.hash(code, 10);
  const targetEmail = normalizedEmail(recipientEmail || user?.email);
  if (usesJsonStore()) {
    await updateJsonStore(data => {
      data.email_verification_codes.filter(item => item.user_id === Number(user.id) && !item.used_at)
        .forEach(item => { item.used_at = new Date().toISOString(); });
      data.email_verification_codes.push({
        id: data.counters.verification++, user_id: Number(user.id), code_hash: codeHash,
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(), verified_at: null,
        used_at: null, created_at: new Date().toISOString()
      });
    });
  } else {
    await pool.query("UPDATE email_verification_codes SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL", [user.id]);
    await pool.query(
      `INSERT INTO email_verification_codes (user_id, code_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '10 minutes')`, [user.id, codeHash]
    );
  }
  await sendVerificationCode({ email: targetEmail, fullName: user.full_name, code });
}

function setSession(req, res, user, transport) {
  const token = tokenFor(user);
  if (transport === "bearer") return { user: publicUser(user), token };
  res.cookie("mwrs_session", token, cookieOptions(req));
  return { user: publicUser(user), token };
}

export async function register(req, res) {
  const customerName = validateCustomerName(req.body.full_name);
  const customerPhone = validateCustomerPhone(req.body.phone, { required: true });
  requireFields(req.body, ["email", "password", "address"]);
  if (String(req.body.password).length < 8) throw new ApiError(422, "Password must be at least 8 characters.");
  const email = normalizedEmail(req.body.email);
  if (!isGmailAddress(email)) throw new ApiError(422, "Please register with a Gmail address.");
  const hash = await bcrypt.hash(req.body.password, 12);
  const user = usesJsonStore() ? await updateJsonStore(data => {
    const existing = data.users.find(account => account.email.toLowerCase() === email);
    if (existing) {
      if (existing.is_verified) {
        throw new ApiError(409, "An account with this email already exists. Please log in.");
      }
      existing.full_name = customerName;
      existing.phone = customerPhone;
      existing.password_hash = hash;
      existing.address = String(req.body.address).trim();
      existing.updated_at = new Date().toISOString();
      return existing;
    }
    const phoneExists = data.users.some(account => account.phone === customerPhone && account.is_verified);
    if (phoneExists) {
      throw new ApiError(409, "An account with this phone number already exists.");
    }
    const created = {
      id: data.counters.user++, full_name: customerName, email,
      phone: customerPhone, password_hash: hash, role: "customer",
      address: String(req.body.address).trim(), photo_url: null, is_active: true,
      is_verified: false,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    data.users.push(created);
    data.addresses.push({
      id: data.counters.address++, user_id: created.id, label: "Home", line_address: created.address,
      phone_number: created.phone, is_default: true, created_at: created.created_at
    });
    return created;
  }) : await withTransaction(async client => {
    const existingResult = await client.query("SELECT id, is_verified FROM users WHERE lower(email) = $1", [email]);
    if (existingResult.rows.length > 0) {
      if (existingResult.rows[0].is_verified) {
        throw new ApiError(409, "An account with this email already exists. Please log in.");
      }
      const updated = await client.query(
        `UPDATE users SET full_name = $1, phone = $2, password_hash = $3, address = $4, updated_at = NOW()
         WHERE id = $5
         RETURNING id, full_name, email, phone, role, address, photo_url, is_active, created_at`,
        [customerName, customerPhone, hash, String(req.body.address).trim(), existingResult.rows[0].id]
      );
      return updated.rows[0];
    }
    const created = await client.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role, address, is_verified)
       VALUES ($1, $2, $3, $4, 'customer', $5, FALSE)
       RETURNING id, full_name, email, phone, role, address, photo_url, is_active, created_at`,
      [customerName, email, customerPhone, hash, String(req.body.address).trim()]
    );
    await client.query(
      `INSERT INTO addresses (user_id, label, line_address, phone_number, is_default)
       VALUES ($1, 'Home', $2, $3, TRUE)`,
      [created.rows[0].id, String(req.body.address).trim(), customerPhone]
    );
    return created.rows[0];
  });
  await createEmailVerificationCode(user, email);
  return ok(res, { verification_required: true, email }, "Verification code sent to your Gmail address.", 201);
}

export async function resendRegistrationCode(req, res) {
  requireFields(req.body, ["email"]);
  const email = normalizedEmail(req.body.email);
  if (!isGmailAddress(email)) throw new ApiError(422, "Please use the Gmail address from your registration.");
  const user = usesJsonStore()
    ? await readJsonStore(data => data.users.find(account => account.email === email && account.role === "customer" && !account.is_verified) || null)
    : (await pool.query(
      "SELECT id, full_name, email FROM users WHERE lower(email) = $1 AND role = 'customer' AND is_verified = FALSE",
      [email]
    )).rows[0];
  if (user) await createEmailVerificationCode(user, email);
  return ok(res, null, "If the account is awaiting verification, a new code has been sent.");
}

export async function verifyRegistrationCode(req, res) {
  requireFields(req.body, ["email", "code"]);
  const email = normalizedEmail(req.body.email);
  const user = usesJsonStore()
    ? await readJsonStore(data => {
      const account = data.users.find(item => item.email === email && item.role === "customer");
      if (!account) return null;
      const verification = data.email_verification_codes.filter(item => item.user_id === account.id && !item.used_at && new Date(item.expires_at) > new Date())
        .sort((left, right) => right.id - left.id)[0];
      return { account, verification };
    })
    : await (async () => {
      const { rows } = await pool.query(
        `SELECT u.id, u.full_name, u.email, u.phone, u.role, u.address, u.photo_url, u.is_active, u.is_verified,
                v.id AS verification_id, v.code_hash, v.expires_at
         FROM users u JOIN email_verification_codes v ON v.user_id = u.id
         WHERE lower(u.email) = $1 AND u.role = 'customer' AND v.used_at IS NULL AND v.expires_at > NOW()
         ORDER BY v.created_at DESC LIMIT 1`, [email]
      );
      if (!rows[0]) return null;
      const { verification_id, code_hash, expires_at, ...account } = rows[0];
      return { account, verification: { id: verification_id, code_hash, expires_at } };
    })();

  if (!user?.account || !user.verification || user.account.is_verified ||
      !(await bcrypt.compare(String(req.body.code).trim(), user.verification.code_hash))) {
    throw new ApiError(400, "The verification code is invalid or expired.");
  }

  const verified = usesJsonStore()
    ? await updateJsonStore(data => {
      const account = data.users.find(item => item.id === user.account.id);
      const code = data.email_verification_codes.find(item => item.id === user.verification.id);
      if (!account || !code || code.used_at || new Date(code.expires_at) <= new Date()) throw new ApiError(400, "The verification code is invalid or expired.");
      account.is_verified = true;
      account.updated_at = new Date().toISOString();
      code.verified_at = account.updated_at;
      code.used_at = account.updated_at;
      return account;
    })
    : await withTransaction(async client => {
      const { rows } = await client.query(
        `UPDATE users SET is_verified = TRUE, updated_at = NOW()
         WHERE id = $1 AND is_verified = FALSE
         RETURNING id, full_name, email, phone, role, address, photo_url, is_active, is_verified, created_at`, [user.account.id]
      );
      if (!rows[0]) throw new ApiError(409, "This account has already been verified.");
      await client.query("UPDATE email_verification_codes SET verified_at = NOW(), used_at = NOW() WHERE id = $1", [user.verification.id]);
      return rows[0];
    });
  return ok(res, setSession(req, res, verified, req.body.transport), "Email verified successfully.");
}

export async function login(req, res) {
  requireFields(req.body, ["password"]);
  const identifier = String(req.body.identifier || req.body.email || "").trim();
  if (!identifier) throw new ApiError(422, "Email or phone is required.");
  const user = usesJsonStore()
    ? await readJsonStore(data => data.users.find(account => account.email.toLowerCase() === identifier.toLowerCase() || account.phone === identifier) || null)
    : (await pool.query(
      `SELECT id, full_name, email, phone, role, address, photo_url, is_active, is_verified, password_hash
       FROM users WHERE lower(email) = lower($1) OR phone = $1 LIMIT 1`, [identifier]
    )).rows[0];
  if (!user || !user.is_active || user.is_verified === false || !(await bcrypt.compare(req.body.password, user.password_hash))) {
    if (user && user.is_verified === false) {
      return res.status(403).json({
        success: false,
        message: "Your email is not verified yet.",
        data: { unverified: true, email: user.email },
        errors: ["EMAIL_NOT_VERIFIED"]
      });
    }
    throw new ApiError(401, "Invalid email/phone or password.");
  }
  return ok(res, setSession(req, res, user, req.body.transport), "Logged in successfully.");
}

export function logout(req, res) {
  res.clearCookie("mwrs_session", { ...cookieOptions(req), maxAge: undefined });
  return ok(res, null, "Logged out successfully.");
}

export async function sendResetCode(req, res) {
  requireFields(req.body, ["email"]);
  const email = normalizedEmail(req.body.email);
  const user = usesJsonStore()
    ? await readJsonStore(data => data.users.find(account => account.email.toLowerCase() === email && account.is_active) || null)
    : (await pool.query("SELECT id, full_name FROM users WHERE lower(email) = $1 AND is_active = TRUE", [email])).rows[0];
  if (user) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const codeHash = await bcrypt.hash(code, 10);
    if (usesJsonStore()) {
      await updateJsonStore(data => data.password_reset_codes.push({
        id: data.password_reset_codes.length + 1, user_id: user.id, code_hash: codeHash,
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(), verified_at: null, used_at: null
      }));
    } else {
      await pool.query(
        `INSERT INTO password_reset_codes (user_id, code_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '10 minutes')`, [user.id, codeHash]
      );
    }
    await sendPasswordResetCode({ email, fullName: user.full_name, code });
  }
  return ok(res, null, "If the account exists, a verification code has been sent.");
}

async function matchingReset(req) {
  requireFields(req.body, ["email", "code"]);
  const reset = usesJsonStore()
    ? await readJsonStore(data => {
      const account = data.users.find(user => user.email.toLowerCase() === String(req.body.email).trim().toLowerCase());
      return data.password_reset_codes.filter(item => item.user_id === account?.id && !item.used_at && new Date(item.expires_at) > new Date())
        .sort((left, right) => right.id - left.id)[0] || null;
    })
    : (await pool.query(
    `SELECT pr.id, pr.user_id, pr.code_hash, pr.expires_at, pr.verified_at
     FROM password_reset_codes pr JOIN users u ON u.id = pr.user_id
     WHERE lower(u.email) = lower($1) AND pr.expires_at > NOW() AND pr.used_at IS NULL
     ORDER BY pr.created_at DESC LIMIT 1`, [String(req.body.email).trim()]
  )).rows[0];
  if (!reset || !(await bcrypt.compare(String(req.body.code), reset.code_hash))) {
    throw new ApiError(400, "The verification code is incorrect or expired.");
  }
  return reset;
}

export async function verifyResetCode(req, res) {
  const reset = await matchingReset(req);
  if (usesJsonStore()) {
    await updateJsonStore(data => {
      const current = data.password_reset_codes.find(item => item.id === reset.id);
      if (current) current.verified_at = new Date().toISOString();
    });
  } else await pool.query("UPDATE password_reset_codes SET verified_at = NOW() WHERE id = $1", [reset.id]);
  return ok(res, null, "Verification code accepted.");
}

export async function resetPassword(req, res) {
  requireFields(req.body, ["email", "code", "password"]);
  if (String(req.body.password).length < 8) throw new ApiError(422, "Password must be at least 8 characters.");
  const reset = await matchingReset(req);
  if (!reset.verified_at) throw new ApiError(403, "Verify the code before resetting the password.");
  const hash = await bcrypt.hash(req.body.password, 12);
  if (usesJsonStore()) {
    await updateJsonStore(data => {
      const user = data.users.find(account => account.id === reset.user_id);
      if (user) { user.password_hash = hash; user.updated_at = new Date().toISOString(); }
      data.password_reset_codes.filter(item => item.user_id === reset.user_id && !item.used_at)
        .forEach(item => { item.used_at = new Date().toISOString(); });
    });
  } else await withTransaction(async client => {
    await client.query("UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2", [hash, reset.user_id]);
    await client.query("UPDATE password_reset_codes SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL", [reset.user_id]);
  });
  return ok(res, null, "Password updated successfully.");
}

export async function getProfile(req, res) {
  return ok(res, publicUser(req.user), "Profile loaded.");
}

export async function updateProfilePhoto(req, res) {
  if (!req.file) throw new ApiError(422, "Choose a photo to upload.");
  const photoUrl = `/uploads/${req.file.filename}`;
  const user = usesJsonStore()
    ? await updateJsonStore(data => {
      const account = data.users.find(item => String(item.id) === String(req.user.id));
      if (!account) throw new ApiError(404, "Account not found.");
      account.photo_url = photoUrl;
      account.updated_at = new Date().toISOString();
      return account;
    })
    : (await pool.query(
      `UPDATE users SET photo_url = $1, updated_at = NOW() WHERE id = $2
       RETURNING id, full_name, email, phone, role, address, photo_url, is_active, is_verified, created_at`,
      [photoUrl, req.user.id]
    )).rows[0];
  return ok(res, publicUser(user), "Profile photo updated.");
}

export async function updateProfile(req, res) {
  if (req.body.photo !== undefined && req.body.photo_url === undefined) {
    req.body.photo_url = req.body.photo;
  }
  const allowed = ["full_name", "email", "phone", "photo_url", "address"];
  const fields = allowed.filter(field => Object.hasOwn(req.body, field));
  if (!fields.length) throw new ApiError(422, "Provide at least one profile field to update.");
  const values = fields.map(field => field === "email" ? String(req.body[field]).trim().toLowerCase() : req.body[field]);
  const updates = fields.map((field, index) => `${field} = $${index + 1}`).join(", ");
  values.push(req.user.id);
  const currentUserId = req.user.id;
  const user = usesJsonStore() ? await updateJsonStore(data => {
    const account = data.users.find(u => String(u.id) === String(currentUserId));
    if (!account) throw new ApiError(404, "Account not found.");
    if (fields.includes("email")) {
      const email = String(req.body.email || "").trim().toLowerCase();
      if (!email) throw new ApiError(422, "Email cannot be empty.");
      const duplicateEmail = data.users.some(u =>
        String(u.id) !== String(currentUserId) &&
        String(u.email || "").trim().toLowerCase() === email
      );
      if (duplicateEmail) throw new ApiError(409, "An account with this email already exists.");
      account.email = email;
    }
    if (fields.includes("phone")) {
      const phone = String(req.body.phone || "").trim();
      if (phone) {
        const duplicatePhone = data.users.some(u =>
          String(u.id) !== String(currentUserId) &&
          String(u.phone || "").trim() === phone &&
          Boolean(u.is_verified)
        );
        if (duplicatePhone) throw new ApiError(409, "An account with this phone number already exists.");
      }
      account.phone = phone;
    }
    if (fields.includes("full_name")) {
      account.full_name = String(req.body.full_name || "").trim() || account.full_name;
    }
    if (fields.includes("photo_url")) {
      account.photo_url = req.body.photo_url || null;
    }
    if (Object.hasOwn(req.body, "address")) {
      const address = String(req.body.address || "").trim();
      account.address = address || null;
      const defaultAddress = data.addresses.find(item => String(item.user_id) === String(account.id) && item.is_default);
      if (defaultAddress) {
        defaultAddress.line_address = address;
        defaultAddress.phone_number = account.phone;
      } else if (address) {
        data.addresses.push({
          id: data.counters.address++,
          user_id: account.id,
          label: "Home",
          line_address: address,
          phone_number: account.phone,
          is_default: true,
          created_at: new Date().toISOString()
        });
      }
    }
    account.updated_at = new Date().toISOString();
    return { ...account };
  }) : await withTransaction(async client => {
    if (fields.includes("email")) {
      const email = String(req.body.email || "").trim().toLowerCase();
      if (!email) throw new ApiError(422, "Email cannot be empty.");
      const existing = await client.query(
        "SELECT id FROM users WHERE LOWER(TRIM(email)) = LOWER(TRIM($1)) AND id::text != $2::text LIMIT 1",
        [email, currentUserId]
      );
      if (existing.rowCount) throw new ApiError(409, "An account with this email already exists.");
    }
    if (fields.includes("phone")) {
      const phone = String(req.body.phone || "").trim();
      if (phone) {
        const existing = await client.query(
          "SELECT id FROM users WHERE phone = $1 AND id::text != $2::text AND is_verified = TRUE LIMIT 1",
          [phone, currentUserId]
        );
        if (existing.rowCount) throw new ApiError(409, "An account with this phone number already exists.");
      }
    }
    const { rows } = await client.query(
      `UPDATE users SET ${updates}, updated_at = NOW() WHERE id = $${values.length}
       RETURNING id, full_name, email, phone, role, address, photo_url, is_active, created_at`, values
    );
    if (!rows[0]) throw new ApiError(404, "Account not found.");
    if (Object.hasOwn(req.body, "address")) {
      const address = String(req.body.address || "").trim();
      await client.query("UPDATE users SET address = $1 WHERE id = $2", [address || null, req.user.id]);
      const updated = await client.query(
        `UPDATE addresses SET line_address = $1, phone_number = $2
         WHERE user_id = $3 AND is_default = TRUE RETURNING id`,
        [address, req.body.phone || req.user.phone, req.user.id]
      );
      if (!updated.rowCount && address) {
        await client.query(
          `INSERT INTO addresses (user_id, label, line_address, phone_number, is_default)
           VALUES ($1, 'Home', $2, $3, TRUE)`, [req.user.id, address, req.body.phone || req.user.phone]
        );
      }
    }
    return { ...rows[0], address: req.body.address === undefined ? rows[0].address : (req.body.address || null) };
  });
  return ok(res, publicUser(user), "Profile updated.");
}