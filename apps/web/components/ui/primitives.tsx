import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { AlertCircleIcon, CheckCircleIcon, ClockIcon, LoaderIcon, XCircleIcon } from "./icons";

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-gray-200 bg-white shadow-sm ${className}`}>{children}</div>;
}

export function SectionHeader({
  icon,
  title,
  subtitle,
  action,
}: {
  icon?: ReactNode;
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3">
      <div className="flex items-start gap-2.5">
        {icon && <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">{icon}</div>}
        <div>
          <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs leading-relaxed text-gray-500">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const variantClass: Record<ButtonVariant, string> = {
  primary: "bg-indigo-600 text-white hover:bg-indigo-500 disabled:bg-gray-300",
  secondary: "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 disabled:text-gray-300 disabled:border-gray-200",
  ghost: "text-gray-500 hover:bg-gray-100 hover:text-gray-700 disabled:text-gray-300",
  danger: "border border-gray-300 bg-white text-red-600 hover:bg-red-50 hover:border-red-200 disabled:text-gray-300 disabled:border-gray-200",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" | "md"; loading?: boolean }) {
  const sizeClass = size === "sm" ? "px-2.5 py-1.5 text-xs" : "px-4 py-2 text-sm";
  return (
    <button
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:cursor-not-allowed ${sizeClass} ${variantClass[variant]} ${className}`}
      disabled={loading || props.disabled}
      {...props}
    >
      {loading && <LoaderIcon className="h-3.5 w-3.5" />}
      {children}
    </button>
  );
}

export function Input({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100 disabled:bg-gray-50 disabled:text-gray-400 ${className}`}
      {...props}
    />
  );
}

type Status = "pending" | "processing" | "ready" | "failed" | "completed" | "queued" | "published" | "container_created" | "cancelled" | string;

const badgeStyle: Record<string, { classes: string; icon: ReactNode }> = {
  ready: { classes: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", icon: <CheckCircleIcon className="h-3 w-3" /> },
  completed: { classes: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", icon: <CheckCircleIcon className="h-3 w-3" /> },
  published: { classes: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", icon: <CheckCircleIcon className="h-3 w-3" /> },
  pending: { classes: "bg-amber-50 text-amber-700 ring-amber-600/20", icon: <ClockIcon className="h-3 w-3" /> },
  processing: { classes: "bg-amber-50 text-amber-700 ring-amber-600/20", icon: <LoaderIcon className="h-3 w-3" /> },
  queued: { classes: "bg-amber-50 text-amber-700 ring-amber-600/20", icon: <ClockIcon className="h-3 w-3" /> },
  container_created: { classes: "bg-amber-50 text-amber-700 ring-amber-600/20", icon: <ClockIcon className="h-3 w-3" /> },
  failed: { classes: "bg-red-50 text-red-700 ring-red-600/20", icon: <AlertCircleIcon className="h-3 w-3" /> },
  cancelled: { classes: "bg-gray-100 text-gray-600 ring-gray-500/20", icon: <XCircleIcon className="h-3 w-3" /> },
};

export function StatusBadge({ status }: { status: Status }) {
  const style = badgeStyle[status] ?? { classes: "bg-gray-100 text-gray-600 ring-gray-500/20", icon: null };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ring-1 ring-inset ${style.classes}`}>
      {style.icon}
      {status.replace(/_/g, " ")}
    </span>
  );
}
