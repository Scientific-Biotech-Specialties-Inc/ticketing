/**
 * The name shown on a chat message. A hospital has several logins, so a customer message names the
 * exact email that posted: "St. Luke's (nurse1@stlukes.ph)". Older messages have no sender_email
 * and keep showing sender_name alone.
 */
export function chatSenderLabel(msg, fallback = '') {
  const name = msg?.sender_name || fallback;
  if (msg?.sender_type === 'customer' && msg?.sender_email) {
    return name ? `${name} (${msg.sender_email})` : msg.sender_email;
  }
  return name;
}

export default chatSenderLabel;
