import React, { useEffect, useState } from 'react';
import {
  Lock,
  User,
  ArrowRight,
  AlertCircle,
  HelpCircle,
  KeyRound,
  Smartphone,
  ShieldCheck,
  ArrowLeft,
} from 'lucide-react';
import { api } from '../api/client';

function detectDeviceName() {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android Phone';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac Browser';
  if (/Linux/i.test(ua)) return 'Linux Browser';
  return 'Web Browser';
}

const INPUT_CLS =
  'w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#090A0F] border border-[#1F2433] focus:border-[#F43F5E] focus:outline-none text-sm text-white placeholder-slate-500 transition-colors';
const LABEL_CLS =
  'block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5';

export default function LoginView({ initialMode = 'login', onAuthenticated }) {
  const [mode, setMode] = useState(initialMode); // 'register' | 'login' | 'forgot'

  // Shared / Login / Register fields
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [deviceName, setDeviceName] = useState(() => detectDeviceName());

  // Register clue fields
  const [clueQuestion, setClueQuestion] = useState('');
  const [clueAnswer, setClueAnswer] = useState('');

  // Forgot Password fields
  const [fetchedClue, setFetchedClue] = useState('');
  const [resetAnswer, setResetAnswer] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setMode(initialMode);
    setError('');
  }, [initialMode]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setError('');
    if (nextMode === 'forgot') {
      setFetchedClue('');
      setResetAnswer('');
      setNewPassword('');
      setConfirmNewPassword('');
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    const trimmedUser = username.trim();
    if (trimmedUser.length < 3 || trimmedUser.length > 32) {
      setError('Username must be 3 to 32 characters.');
      return;
    }
    if (password.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!clueQuestion.trim()) {
      setError('Please enter your custom security clue.');
      return;
    }
    if (!clueAnswer.trim()) {
      setError('Please enter your secret clue answer.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const res = await api.register(trimmedUser, password, clueQuestion.trim(), clueAnswer);
      onAuthenticated?.({ ...res, auth_enabled: true });
    } catch (err) {
      setError(err?.message || 'Registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Enter your username and password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.login(username.trim(), password, deviceName.trim());
      onAuthenticated?.({ ...res, auth_enabled: true });
    } catch (err) {
      setError(err?.message || 'Invalid username or password.');
    } finally {
      setBusy(false);
    }
  };

  const handleFetchClue = async (e) => {
    e.preventDefault();
    if (!username.trim()) {
      setError('Enter your username to look up your security clue.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.getClue(username.trim());
      setFetchedClue(res?.clue_question || '');
    } catch (err) {
      setFetchedClue('');
      setError(err?.message || 'Could not find a security clue for that username.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (!resetAnswer.trim()) {
      setError('Enter your clue answer.');
      return;
    }
    if (newPassword.length < 4) {
      setError('New password must be at least 4 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const res = await api.resetPassword(username.trim(), resetAnswer, newPassword);
      onAuthenticated?.({ ...res, auth_enabled: true });
    } catch (err) {
      setError(err?.message || 'Incorrect clue answer.');
    } finally {
      setBusy(false);
    }
  };

  const subtitle =
    mode === 'register'
      ? 'Create your administrator account'
      : mode === 'forgot'
      ? 'Recover access with your security clue'
      : 'Sign in to stream your comic library';

  return (
    <div className="min-h-[100dvh] w-full bg-[#090A0F] text-slate-100 flex items-center justify-center p-4 relative overflow-hidden">
      {/* Midnight Stream ambient glow */}
      <div className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[520px] h-[320px] rounded-full bg-[#F43F5E]/10 blur-[120px]" />

      <div className="relative w-full max-w-md rounded-2xl bg-[#131620]/95 backdrop-blur-xl border border-[#1F2433] p-6 sm:p-7 shadow-2xl">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-xl bg-[#F43F5E]/15 border border-[#F43F5E]/30 flex items-center justify-center shrink-0">
            <img src="/logo.svg" alt="Comivara" className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-white">Comivara</h1>
            <p className="text-xs text-slate-400">{subtitle}</p>
          </div>
        </div>

        {mode === 'register' && (
          <form onSubmit={handleRegister} className="space-y-3.5">
            <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl bg-[#10B981]/10 border border-[#10B981]/30 text-xs text-slate-300 leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0 mt-0.5" />
              <span>
                Your account is saved locally in <span className="font-mono text-[#10B981]">data/server.db</span>. Your custom security clue will be shown if you ever forget your password.
              </span>
            </div>

            <div>
              <label className={LABEL_CLS}>Username</label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className={INPUT_CLS}
                  placeholder="Choose a username (3–32 chars)"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={INPUT_CLS}
                    placeholder="Min 4 chars"
                  />
                </div>
              </div>
              <div>
                <label className={LABEL_CLS}>Confirm Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className={INPUT_CLS}
                    placeholder="Repeat password"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className={LABEL_CLS}>
                Security Clue
              </label>
              <div className="relative">
                <HelpCircle className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={clueQuestion}
                  onChange={(e) => setClueQuestion(e.target.value)}
                  className={INPUT_CLS}
                  placeholder="e.g. Name of my first pet?"
                />
              </div>
            </div>

            <div>
              <label className={LABEL_CLS}>Clue Answer</label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={clueAnswer}
                  onChange={(e) => setClueAnswer(e.target.value)}
                  className={INPUT_CLS}
                  placeholder="Case-insensitive secret answer"
                />
              </div>
            </div>

            {error && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F43F5E]/10 border border-[#F43F5E]/30 text-xs text-[#FDA4AF]">
                <AlertCircle className="w-4 h-4 shrink-0 text-[#F43F5E]" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors shadow-lg shadow-[#F43F5E]/20"
            >
              <span>{busy ? 'Creating Account...' : 'Create Account & Enter'}</span>
              {!busy && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>
        )}

        {mode === 'login' && (
          <>
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className={LABEL_CLS}>Username</label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className={INPUT_CLS}
                    placeholder="Enter username"
                  />
                </div>
              </div>

              <div>
                <label className={LABEL_CLS}>Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={INPUT_CLS}
                    placeholder="Enter password"
                  />
                </div>
              </div>

              <div>
                <label className={LABEL_CLS}>Device Name</label>
                <div className="relative">
                  <Smartphone className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    className={INPUT_CLS}
                    placeholder="Windows Browser / Android Phone"
                  />
                </div>
              </div>

              {error && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F43F5E]/10 border border-[#F43F5E]/30 text-xs text-[#FDA4AF]">
                  <AlertCircle className="w-4 h-4 shrink-0 text-[#F43F5E]" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors shadow-lg shadow-[#F43F5E]/20"
              >
                <span>{busy ? 'Signing in...' : 'Sign In'}</span>
                {!busy && <ArrowRight className="w-4 h-4" />}
              </button>
            </form>

            <div className="mt-4 pt-3 border-t border-[#1F2433] text-center">
              <button
                type="button"
                onClick={() => switchMode('forgot')}
                className="text-xs font-medium text-slate-400 hover:text-[#F43F5E] transition-colors"
              >
                Forgot Password?
              </button>
            </div>
          </>
        )}

        {mode === 'forgot' && (
          <div className="space-y-4">
            <form onSubmit={handleFetchClue} className="space-y-3">
              <div>
                <label className={LABEL_CLS}>Username</label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setFetchedClue('');
                    }}
                    className={INPUT_CLS}
                    placeholder="Enter your username"
                  />
                </div>
              </div>

              {!fetchedClue && (
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <HelpCircle className="w-4 h-4" />
                  <span>{busy ? 'Looking up clue...' : 'Show Security Clue'}</span>
                </button>
              )}
            </form>

            {fetchedClue && (
              <form onSubmit={handleResetPassword} className="space-y-3.5">
                <div className="p-3.5 rounded-xl bg-[#10B981]/10 border border-[#10B981]/35">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#10B981] mb-1">
                    Your Security Clue
                  </div>
                  <div className="text-sm font-semibold text-white">{fetchedClue}</div>
                </div>

                <div>
                  <label className={LABEL_CLS}>Clue Answer</label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={resetAnswer}
                      onChange={(e) => setResetAnswer(e.target.value)}
                      className={INPUT_CLS}
                      placeholder="Enter your secret answer"
                    />
                  </div>
                </div>

                <div>
                  <label className={LABEL_CLS}>New Password</label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className={INPUT_CLS}
                      placeholder="Min 4 characters"
                    />
                  </div>
                </div>

                <div>
                  <label className={LABEL_CLS}>Confirm New Password</label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      className={INPUT_CLS}
                      placeholder="Repeat new password"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-4 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors shadow-lg shadow-[#F43F5E]/20"
                >
                  <span>{busy ? 'Resetting...' : 'Reset Password & Sign In'}</span>
                  {!busy && <ArrowRight className="w-4 h-4" />}
                </button>
              </form>
            )}

            {error && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F43F5E]/10 border border-[#F43F5E]/30 text-xs text-[#FDA4AF]">
                <AlertCircle className="w-4 h-4 shrink-0 text-[#F43F5E]" />
                <span>{error}</span>
              </div>
            )}

            <div className="pt-2 border-t border-[#1F2433] text-center">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Sign In</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
