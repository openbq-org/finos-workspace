import { UNIQUE_AVATAR_COLORS } from "~/lib/constants";

export function getUserInitials(name: string) {
  if (!name) return "";
  const nameParts = name.split(" ");
  return (
    nameParts[0].charAt(0) +
    (nameParts.length > 1 ? nameParts[nameParts.length - 1].charAt(0) : "")
  );
}

export function colorForEmail(email: string) {
  return UNIQUE_AVATAR_COLORS[email.charCodeAt(0) % UNIQUE_AVATAR_COLORS.length];
}
