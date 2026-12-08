import { z } from "zod";

export const projectTitleSchema = z
  .string()
  .trim()
  .min(1, "Укажите название проекта.")
  .max(120, "Название должно быть не длиннее 120 символов.")
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
    message: "Название содержит недопустимые символы.",
  });

export const projectCreateSchema = z.object({
  title: projectTitleSchema,
});