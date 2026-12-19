import { ConsoleSmsProvider } from './sms';

describe('ConsoleSmsProvider (development)', () => {
  it('prints the full number and the code on one plain line', async () => {
    const lines: string[] = [];
    await new ConsoleSmsProvider((l) => lines.push(l)).send(
      '+919876543210',
      'Your DoctorDost verification code is 482913. It expires in 5 minutes. Do not share it with anyone.',
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[DEV SMS\] to \+919876543210 \| OTP: 482913 \| Your DoctorDost/);
  });
});
