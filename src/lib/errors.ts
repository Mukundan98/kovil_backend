import type { Temple, TempleRole } from "@prisma/client";
import type { Permission } from "./permissions";

export class AppError extends Error {
  status: number;
  code: string;

  constructor(status: number, message: string, code = "APP_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface AuthContext {
  user: {
    id: string;
    name: string;
    email: string;
  };
  temple: Temple;
  roles: TempleRole[];
  permissions: Set<Permission>;
}
