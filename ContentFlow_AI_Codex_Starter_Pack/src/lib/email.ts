import nodemailer from "nodemailer";

type AuthEmail = {
  to: string;
  subject: string;
  text: string;
};

export async function sendAuthEmail(message: AuthEmail): Promise<void> {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT);
  const from = process.env.SMTP_FROM;

  if (!host || !Number.isInteger(port) || port < 1 || port > 65_535 || !from) {
    throw new Error("Email delivery is not configured.");
  }

  const user = process.env.SMTP_USER;
  const password = process.env.SMTP_PASSWORD;
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    ...(user && password ? { auth: { user, pass: password } } : {}),
  });

  await transporter.sendMail({ from, ...message });
}