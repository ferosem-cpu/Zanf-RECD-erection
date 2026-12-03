import Link from "next/link";

export default function MorePage() {
  return (
    <>
      <h1 className="text-2xl">More</h1>
      <Link href="/notifications" className="card block font-semibold">Notifications</Link>
      <Link href="/profile" className="card block font-semibold">Profile and sign out</Link>
    </>
  );
}
