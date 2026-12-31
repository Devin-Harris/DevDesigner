import type { Mail } from '../../platform/mail/mail.service';

/** The "forgot password" message. `link` is made by the server, so it needs no escaping. */
export function resetMail(to: string, link: string): Mail {
  const lines = [
    'Someone asked to reset the password of your DevDesigner account.',
    'The link works once, for one hour. If this was not you, ignore this email: your password stays as it is.',
  ];
  return {
    to,
    subject: 'Reset your DevDesigner password',
    text: `${lines[0]}\n\nChoose a new password:\n${link}\n\n${lines[1]}\n`,
    html: `<div style="font:15px/1.5 system-ui,sans-serif;color:#1c2330;max-width:480px">
<p>${lines[0]}</p>
<p><a href="${link}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#4f63d6;color:#ffffff;text-decoration:none;font-weight:600">Choose a new password</a></p>
<p style="color:#6b707a">${lines[1]}</p>
</div>`,
  };
}
