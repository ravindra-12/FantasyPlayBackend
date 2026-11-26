import type { Request, Response } from "express";
import type { z } from "zod";
export type Handler = (req: Request, res: Response) => unknown;
type Options = {
    adminBearer?: boolean;
    cricket?: boolean;
    permission?: string;
    description?: string;
    protected?: boolean;
    input?: z.ZodType;
    output?: z.ZodType;
    status?: number;
    file?: boolean;
    image?: boolean;
    paged?: boolean;
    example?: object;
};
export type Route = (
    method: "get" | "patch" | "post" | "delete",
    path: string,
    summary: string,
    opt: Options,
    handler: Handler,
) => void;
