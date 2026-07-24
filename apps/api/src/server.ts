import { createApp } from "./app.js";
import { config } from "./config/index.js";

const app = createApp();

app.listen(config.port, () => {
  console.log(`api listening on :${config.port}`);
});

// Defense in depth alongside asyncHandler wrapping every route: any promise rejection that
// still escapes (a future route added without the wrapper, a rejection from outside a request
// context) should log and keep serving, not silently take the whole process down. Confirmed
// live that the unguarded version of this crashes the entire API on a single bad request.
process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason);
});
