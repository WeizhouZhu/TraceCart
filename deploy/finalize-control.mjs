import { rename } from "node:fs/promises";
await rename("dist/control/control.html", "dist/control/index.html");
