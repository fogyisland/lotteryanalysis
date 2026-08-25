'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'disclaimerAccepted';
const DISCLAIMER_TEXT = '本算法基于统计学模型与传统数理模型生成，仅供数据分析与娱乐交流使用，不构成任何中奖保证或投注建议。彩票开奖为独立随机事件，历史数据无法预测未来结果。';

export default function Disclaimer() {
  const [showModal, setShowModal] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
    const accepted = localStorage.getItem(STORAGE_KEY);
    if (accepted !== '1') setShowModal(true);
  }, []);

  const accept = () => {
    localStorage.setItem(STORAGE_KEY, '1');
    setShowModal(false);
  };

  return (
    <>
      {hydrated && (
        <div className="predict-banner" role="alert">
          <span className="predict-banner-icon">⚠</span>
          <span className="predict-banner-text">{DISCLAIMER_TEXT}</span>
        </div>
      )}
      {hydrated && showModal && (
        <div className="predict-modal-overlay" role="dialog" aria-modal="true">
          <div className="predict-modal">
            <h3>重要提示</h3>
            <p>{DISCLAIMER_TEXT}</p>
            <button onClick={accept} className="predict-modal-button">
              我已了解，继续浏览
            </button>
          </div>
        </div>
      )}
    </>
  );
}
