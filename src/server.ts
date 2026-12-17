import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { getEnv } from "./lib/env";
import authRouter from "./routes/auth";
import dashboardRouter from "./routes/dashboard";
import receiptsRouter from "./routes/receipts";
import categoriesRouter from "./routes/categories";
import signatoriesRouter from "./routes/signatories";
import stockRouter from "./routes/stock";
import reportsRouter from "./routes/reports";
import adminRouter from "./routes/admin";
import filesRouter from "./routes/files";

const env = getEnv();
const app = express();

app.use(
  cors({
    origin: env.FRONTEND_URL.split(",").map((u) => u.trim()),
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "kovil-manage-backend" });
});

app.use("/api/auth", authRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/receipts", receiptsRouter);
app.use("/api/receipt-categories", categoriesRouter);
app.use("/api/signatories", signatoriesRouter);
app.use("/api", stockRouter);
app.use("/api/reports", reportsRouter);
app.use("/api", adminRouter);
app.use("/api/files", filesRouter);

app.listen(env.PORT, () => {
  console.log(`Kovil backend listening on http://localhost:${env.PORT}`);
});
