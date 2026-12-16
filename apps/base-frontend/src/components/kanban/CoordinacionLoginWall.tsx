import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Eye, EyeOff, KeyRound } from 'lucide-react';
import { loginUsuarioCoordinacion } from '../../services/planeacionApi';
import type { UsuarioCoordinacionSession } from '../../types/planeacion';

interface CoordinacionLoginWallProps {
  onAuthenticated: (user: UsuarioCoordinacionSession) => void;
  theme?: 'light' | 'dark';
}

export const CoordinacionLoginWall: React.FC<CoordinacionLoginWallProps> = ({
  onAuthenticated,
  theme = 'light',
}) => {
  const isDark = theme === 'dark';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => userInputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setError('Ingresá tu usuario y contraseña de Coordinación.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await loginUsuarioCoordinacion({
        nombre_usuario: cleanUser,
        password,
      });
      if (res.authenticated && res.user) {
        onAuthenticated(res.user);
      } else {
        setError(res.error || 'Credenciales inválidas.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al iniciar sesión.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className={`min-h-screen w-full flex items-center justify-center p-4 select-none ${
        isDark ? 'bg-[#070A0F] text-[#F8FAFC]' : 'bg-[#F1F5F9] text-[#0F172A]'
      }`}
    >
      <div
        className={`w-full max-w-[380px] rounded-2xl p-7 shadow-xl flex flex-col gap-5 border ${
          isDark
            ? 'bg-[#111827] border-slate-600'
            : 'bg-white border-slate-400'
        }`}
      >
        <div className="text-center flex flex-col items-center">
          <div
            className={`w-12 h-12 rounded-xl inline-flex items-center justify-center mb-3 border ${
              isDark
                ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                : 'bg-emerald-700/10 border-emerald-700/30 text-emerald-800'
            }`}
          >
            <KeyRound size={24} strokeWidth={2} aria-hidden="true" focusable="false" />
          </div>
          <h1
            className={`text-lg font-extrabold tracking-wider uppercase font-mono ${
              isDark ? 'text-[#F8FAFC]' : 'text-[#0F172A]'
            }`}
          >
            COORDINACIÓN · ACCESO
          </h1>
          <p className={`text-xs mt-1 ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
            Acceso exclusivo para usuarios de Coordinación
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className={`p-3 rounded-xl border flex items-center gap-2 text-xs ${
              isDark
                ? 'bg-red-950/60 border-red-500/50 text-red-200'
                : 'bg-red-50 border-red-300 text-red-800'
            }`}
          >
            <AlertCircle
              size={16}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className={`shrink-0 ${isDark ? 'text-red-300' : 'text-red-700'}`}
            />
            <span className="leading-tight">{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="coord-wall-username"
              className={`text-xs font-bold uppercase tracking-wider font-mono ${
                isDark ? 'text-slate-300' : 'text-slate-700'
              }`}
            >
              Usuario
            </label>
            <input
              ref={userInputRef}
              id="coord-wall-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Usuario"
              autoComplete="username"
              className={`w-full h-11 px-3.5 border border-slate-500 rounded-lg text-base sm:text-sm font-mono font-semibold outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                isDark
                  ? 'bg-[#0B111D] text-[#F8FAFC] placeholder:text-slate-400 focus:border-emerald-400 focus-visible:ring-emerald-400 focus-visible:ring-offset-[#111827]'
                  : 'bg-white text-[#0F172A] placeholder:text-slate-500 focus:border-[#0F172A] focus-visible:ring-[#2563EB] focus-visible:ring-offset-white'
              }`}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="coord-wall-password"
              className={`text-xs font-bold uppercase tracking-wider font-mono ${
                isDark ? 'text-slate-300' : 'text-slate-700'
              }`}
            >
              Contraseña
            </label>
            <div className="relative">
              <input
                id="coord-wall-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="current-password"
                className={`w-full h-11 px-3.5 pr-12 border border-slate-500 rounded-lg text-base sm:text-sm font-mono font-semibold outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                  isDark
                    ? 'bg-[#0B111D] text-[#F8FAFC] placeholder:text-slate-400 focus:border-emerald-400 focus-visible:ring-emerald-400 focus-visible:ring-offset-[#111827]'
                    : 'bg-white text-[#0F172A] placeholder:text-slate-500 focus:border-[#0F172A] focus-visible:ring-[#2563EB] focus-visible:ring-offset-white'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((p) => !p)}
                aria-label="Mostrar u ocultar contraseña"
                className={`w-11 h-11 sm:w-9 sm:h-9 rounded-lg absolute right-0.5 sm:right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 ${
                  isDark
                    ? 'text-slate-300 hover:text-white focus-visible:ring-emerald-400'
                    : 'text-slate-600 hover:text-[#0F172A] focus-visible:ring-[#2563EB]'
                }`}
              >
                {showPassword ? (
                  <EyeOff size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                ) : (
                  <Eye size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading || !username.trim() || !password}
            className={`w-full h-12 sm:h-11 mt-1 px-4 rounded-lg border border-transparent bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-50 text-white text-base sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-all cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${
              isDark
                ? 'focus-visible:ring-emerald-400 focus-visible:ring-offset-[#111827]'
                : 'focus-visible:ring-emerald-700 focus-visible:ring-offset-white'
            }`}
          >
            {loading ? (
              <span>Verificando...</span>
            ) : (
              <>
                <span>Ingresar</span>
                <ArrowRight size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};
