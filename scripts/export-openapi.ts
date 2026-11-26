import { writeFile } from "node:fs/promises";
import SwaggerParser from "@apidevtools/swagger-parser";
import { app } from "../src/app";

async function exportSpec() {
    const doc = app.locals.openApi;
    await SwaggerParser.validate(structuredClone(doc));
    await writeFile(
        "openapi.json",
        JSON.stringify(doc, null, 2) + "\n",
        "utf8",
    );
}

exportSpec().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
