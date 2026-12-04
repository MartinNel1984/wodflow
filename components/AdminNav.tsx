"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Logo } from "@/components/Logo";

const links = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/events", label: "Events" },
  { href: "/athletes", label: "Athletes" },
  { href: "/gyms", label: "Gyms" },
  { href: "/score", label: "Score Entry" },
  { href: "/checkin", label: "Check-in" },
  { href: "/leaderboards", label: "Leaderboard" },
  { href: "/heats", label: "Heats" },
  { href: "/workouts", label: "Workouts" },
  { href: "/series", label: "Series" },
  { href: "/historical-results", label: "Historical Results" },
  { href: "/brand-kits", label: "Brand Kits" },
  { href: "/hub-photos", label: "Hub Photos" },
  { href: "/photo-feedback", label: "Photo Feedback" },
  { href: "/hub-news", label: "Hub News" },
  { href: "/pb-board", label: "PB Board" },
  { href: "/judges", label: "Judges" },
  { href: "/judge-applications", label: "Judge Signups" },
  { href: "/settings", label: "Settings" },
];

export default function AdminNav() {
  const pathname = usePathname();
  const router = useRouter();

  async function signOut() {
    await fetch("/api/auth/signout", { method: "POST" });
    router.replace("/login");
  }

  return (
    <nav className="flex items-center justify-between border-b border-ink/10 px-4 sm:px-6 lg:px-8 py-4 mb-4">
      <div className="text-lg font-semibold">
        <Logo />
      </div>
      <div className="flex items-center gap-6">
        {links.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className={`text-sm font-semibold ${
              pathname.startsWith(link.href) ? "text-accent" : "text-ink/60 hover:text-ink"
            }`}
          >
            {link.label}
          </Link>
        ))}
        <button onClick={signOut} className="text-sm text-ink/60 hover:text-ink">
          Sign out
        </button>
      </div>
    </nav>
  );
}
