import { createHash, timingSafeEqual } from "node:crypto";
import { ApiError } from "../shared/api-error.js";

// A single optional cricket operator until the application supplies Phase B RBAC.
export async function requireCricketOperator(
    header: string,
    permission: string,
) {
    const expected = process.env.CRICKET_OPERATOR_TOKEN_SHA256;
    const token = /^Bearer ([^ ]+)$/i.exec(header)?.[1];
    if (
        permission !== "match.write" ||
        !expected ||
        !/^[a-f\d]{64}$/i.test(expected) ||
        !token ||
        !timingSafeEqual(
            createHash("sha256").update(token).digest(),
            Buffer.from(expected, "hex"),
        )
    )
        throw new ApiError(
            403,
            "FORBIDDEN",
            "Missing cricket operator permission",
        );
}
