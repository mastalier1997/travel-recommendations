/** One identifying User-Agent for every outbound API call that sends one. Nominatim's
 * usage policy asks for real contact info; an anonymous default UA gets silently
 * throttled or blocked. Server only: reads an env var. */
export function userAgentHeaders(): HeadersInit {
  const contact = process.env.NOMINATIM_CONTACT ?? 'no-contact-configured';
  return { 'User-Agent': `Wanderlist/1 (${contact})` };
}
