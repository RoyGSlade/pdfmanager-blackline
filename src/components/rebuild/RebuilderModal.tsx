import React from 'react';

/** Phase 4: turn a legacy PDF form into a clean, modern HTML/PDF template. */
export const RebuilderModal: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div role="dialog" aria-label="Modernize form" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
    <div className="rounded-2xl border border-white/10 bg-[#101013] p-6 text-sm text-white">
      <p>Modernize form is coming in this build.</p>
      <button onClick={onClose} className="mt-4 rounded-full bg-white px-4 py-1.5 text-black">Close</button>
    </div>
  </div>
);
