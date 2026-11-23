/** 14 illustrated student avatars (generated with Vultr z-image-turbo), shared by the web and Android apps. */
export const AVATAR_IDS = ["a01", "a02", "a03", "a04", "a05", "a06", "a07", "a08", "a09", "a10", "a11", "a12", "a13", "a14"];

/** Matches each sample-class student to a fitting avatar. */
export const SAMPLE_AVATARS: Record<string, string> = {
  Amina: "a01",
  Mateo: "a04",
  Chloé: "a09",
  Juma: "a02",
  Priya: "a11",
  Omar: "a06",
  Sofia: "a07",
  Liam: "a08",
  Nadia: "a13",
  Zainab: "a03",
};

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/** The avatar to show: the chosen one, or a stable pick from the student's id so it never changes. */
export function avatarId(s: { id: string; avatar?: string }): string {
  return s.avatar && AVATAR_IDS.includes(s.avatar) ? s.avatar : AVATAR_IDS[hash(s.id) % AVATAR_IDS.length];
}

export const avatarUrl = (s: { id: string; avatar?: string }) => `/avatars/${avatarId(s)}.jpg`;

/** First avatar not used yet in this class (so classmates look different), else a rotating pick. */
export function nextAvatar(used: Array<string | undefined>): string {
  const free = AVATAR_IDS.find((a) => !used.includes(a));
  return free ?? AVATAR_IDS[used.length % AVATAR_IDS.length];
}
