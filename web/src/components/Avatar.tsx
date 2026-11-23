import { avatarUrl } from "../lib/avatars";

export default function Avatar({ s, size = 44 }: { s: { id: string; avatar?: string; firstName: string }; size?: number }) {
  return (
    <img
      className="av"
      src={avatarUrl(s)}
      alt={s.firstName}
      width={size}
      height={size}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
      loading="lazy"
    />
  );
}
