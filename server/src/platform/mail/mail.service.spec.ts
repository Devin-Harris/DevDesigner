import { ConfigService } from '@nestjs/config';
import { createServer, type Socket } from 'node:net';
import { MailService } from './mail.service';

const service = (env: Record<string, string>): MailService => new MailService(new ConfigService(env));
const mail = { to: 'ada@example.com', subject: 'Hello', text: 'Hi', html: '<p>Hi</p>' };

describe('MailService', () => {
  const nodeEnv = process.env.NODE_ENV;
  const realFetch = global.fetch;
  afterEach(() => {
    process.env.NODE_ENV = nodeEnv;
    global.fetch = realFetch;
  });

  it('is off in production until a way to send is configured, and always in the desktop app', () => {
    process.env.NODE_ENV = 'production';
    expect(service({}).available).toBe(false);
    expect(service({ RESEND_API_KEY: 'k', MAIL_FROM: 'a@b.c' }).available).toBe(true);
    expect(service({ SMTP_URL: 'smtp://localhost', MAIL_FROM: 'a@b.c' }).available).toBe(true);
    expect(service({ SMTP_URL: 'smtp://localhost', DESKTOP: 'true' }).available).toBe(false);
  });

  it('sends through Resend and never repeats its answer in an error', async () => {
    const calls: { url: string; body: string }[] = [];
    let status = 200;
    global.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return new Response('ada@example.com is blocked', { status });
    }) as unknown as typeof fetch;
    const mailer = service({ RESEND_API_KEY: 'secret-key', MAIL_FROM: 'DevDesigner <no-reply@example.com>' });
    await mailer.send(mail);
    expect(JSON.parse(calls[0].body)).toMatchObject({ to: ['ada@example.com'], from: 'DevDesigner <no-reply@example.com>' });
    status = 422;
    await expect(mailer.send(mail)).rejects.toThrow('HTTP 422');
    await expect(mailer.send(mail)).rejects.not.toThrow(/ada@example/);
  });

  it('hands the message to a mail server', async () => {
    const heard: string[] = [];
    const talk = (socket: Socket): void => {
      let body = false;
      socket.write('220 test ESMTP\r\n');
      socket.on('data', (chunk) => {
        for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
          heard.push(line);
          if (body) {
            if (line !== '.') continue;
            body = false;
            socket.write('250 taken\r\n');
          } else if (line === 'DATA') {
            body = true;
            socket.write('354 go on\r\n');
          } else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('250 ok\r\n');
        }
      });
    };
    const server = createServer(talk);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      await service({ SMTP_URL: `smtp://127.0.0.1:${port}`, MAIL_FROM: 'DevDesigner <no-reply@example.com>' }).send(mail);
    } finally {
      server.close();
    }
    expect(heard).toContain('RCPT TO:<ada@example.com>');
    expect(heard.some((l) => l === 'Subject: Hello')).toBe(true);
  });
});
