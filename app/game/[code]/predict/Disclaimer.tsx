'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'disclaimerAccepted';
const DISCLAIMER_TEXT = '本算法基于统计学模型与传统数理模型生成，仅供数据分析与娱乐交流使用，不构成任何中奖保证或投注建议。彩票开奖为独立随机事件，历史数据无法预测未来结果。';

export default function Disclaimer() {
  const [showModal, setShowModal] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setHydrated(true);
    const accepted = localStorage.getItem(STORAGE_KEY);
    if (accepted !== '1') setShowModal(true);
  }, []);

  const accept = useCallback(() => {
    localStorage.setItem(STORAGE_KEY, '1');
    setShowModal(false);
  }, []);

  useEffect(() => {
    if (!showModal) return;
    btnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') accept();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showModal, accept]);

  return (
    <>
      {hydrated && (
        <div className="predict-banner" role="alert">
          <span className="predict-banner-icon" aria-hidden="true">⚠</span>
          <span className="predict-banner-text">{DISCLAIMER_TEXT}</span>
        </div>
      )}
      {hydrated && showModal && (
        <div
          className="predict-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="predict-disclaimer-title"
        >
          <div className="predict-modal">
            <h3 id="predict-disclaimer-title">重要提示</h3>
            <p>{DISCLAIMER_TEXT}</p>
            <button ref={btnRef} type="button" onClick={accept} className="predict-modal-button">
              我已了解，继续浏览
            </button>
          </div>
        </div>
      )}
    </>
  );
}
