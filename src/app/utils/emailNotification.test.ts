// The OTP email prints the code on one terminal line in development, never in production or tests.
import { printDevOtp } from './emailNotification';

describe('printDevOtp', () => {
  it('prints the address and the code on one line in development', () => {
    const lines: string[] = [];
    expect(printDevOtp('a@example.com', '123456', 'Verify your email', 'development', (l) => lines.push(l))).toBe(true);
    expect(lines).toEqual(['[DEV EMAIL] to a@example.com | OTP: 123456 | Verify your email']);
  });

  it.each(['production', 'test'])('prints nothing when NODE_ENV=%s', (env) => {
    const print = jest.fn();
    expect(printDevOtp('a@example.com', '123456', 'Verify your email', env, print)).toBe(false);
    expect(print).not.toHaveBeenCalled();
  });
});
