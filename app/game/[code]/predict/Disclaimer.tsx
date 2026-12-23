'use client';

import { useEffect, useRef } from 'react';

const STORAGE_KEY = 'disclaimerAccepted';
const DISCLAIMER_TEXT = '本算法基于统计学模型与传统数理模型生成，仅供数据分析与娱乐交流使用，不构成任何中奖保证或投注建议。彩票开奖为独立随机事件，历史数据无法预测未来结果。';

export default function Disclaimer() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    try {
      if (localStorage.getItem(STORAGE_KEY) === '1') return;
    } catch (error) {
      console.warn('无法读取预测提示的确认状态', error);
    }
    dialog.showModal();
  }, []);

  function accept() {
    try {
      localStorage.setItem(STORAGE_KEY, '1');
    } catch (error) {
      console.warn('无法保存预测提示的确认状态', error);
    }
    dialogRef.current?.close();
  }

  return (
    <>
      <div className="predict-banner" ref={bannerRef} tabIndex={-1}>
        <span className="predict-banner-icon" aria-hidden="true">⚠</span>
        <span className="predict-banner-text">{DISCLAIMER_TEXT}</span>
      </div>
      <dialog
        ref={dialogRef}
        className="predict-modal"
        aria-labelledby="predict-disclaimer-title"
        aria-describedby="predict-disclaimer-text"
        onClose={() => {
          if (document.activeElement === document.body) bannerRef.current?.focus();
        }}
      >
        <h2 id="predict-disclaimer-title">开始前请了解</h2>
        <p id="predict-disclaimer-text">{DISCLAIMER_TEXT}</p>
        <button type="button" onClick={accept} className="predict-modal-button">
          我已了解，继续浏览
        </button>
      </dialog>
    </>
  );
}
