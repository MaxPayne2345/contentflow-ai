import { z } from "zod";

export const authEmailSchema = z.string().trim().email().max(320);
export const authPasswordSchema = z.string().min(12).max(128);

export const signUpSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: authEmailSchema,
  password: authPasswordSchema,
});

export const signInSchema = z.object({
  email: authEmailSchema,
  password: authPasswordSchema,
});