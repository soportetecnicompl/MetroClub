'use client';

import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';

/**
 * Escáner QR con la cámara trasera. Llama a `onDetect` una vez por lectura y se pausa; el
 * padre decide si lo vuelve a activar (cambiando `active` o `resetKey`).
 */
export function QrScanner({
  active,
  onDetect,
  hint,
  resetKey = 0,
}: {
  active: boolean;
  onDetect: (text: string) => void;
  hint?: string;
  resetKey?: number;
}) {
  const [status, setStatus] = useState<'idle' | 'starting' | 'active' | 'error'>('idle');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef<number | null>(null);
  // El bucle de requestAnimationFrame vive fuera del render: el ref evita que use un callback viejo.
  const onDetectRef = useRef(onDetect);
  useEffect(() => {
    onDetectRef.current = onDetect;
  }, [onDetect]);

  useEffect(() => {
    let cancelled = false;

    const stop = () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setStatus('idle');
    };

    const start = async () => {
      setStatus('starting');
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return stop();
        video.srcObject = stream;
        await video.play();
        setStatus('active');

        const tick = () => {
          const canvas = canvasRef.current;
          if (video.readyState === video.HAVE_ENOUGH_DATA && canvas) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const code = jsQR(image.data, image.width, image.height);
              if (code?.data) {
                stop();
                onDetectRef.current(code.data);
                return;
              }
            }
          }
          frameRef.current = requestAnimationFrame(tick);
        };
        frameRef.current = requestAnimationFrame(tick);
      } catch {
        if (!cancelled) setStatus('error');
      }
    };

    if (active) start();
    return () => {
      cancelled = true;
      stop();
    };
  }, [active, resetKey]);

  if (!active) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ position: 'relative', borderRadius: 'var(--radius-sm)', overflow: 'hidden', background: '#000', aspectRatio: '1 / 1' }}>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video ref={videoRef} muted playsInline style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        <div
          aria-hidden
          style={{ position: 'absolute', inset: '15%', border: '3px solid var(--blue-100)', borderRadius: 12, boxShadow: '0 0 0 1000px rgba(0,0,0,0.35)' }}
        />
        <canvas ref={canvasRef} style={{ display: 'none' }} />
        {status !== 'active' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              padding: 16,
              color: '#fff',
              fontSize: 13,
              background: 'rgba(0,0,0,0.55)',
            }}
          >
            {status === 'starting' && 'Iniciando cámara…'}
            {status === 'error' && 'No se pudo acceder a la cámara. Revisa los permisos o usa el campo de texto.'}
            {status === 'idle' && 'Cámara detenida.'}
          </div>
        )}
      </div>
      {hint && <span style={{ fontSize: 13, textAlign: 'center', color: 'var(--black-60)' }}>{hint}</span>}
    </div>
  );
}
