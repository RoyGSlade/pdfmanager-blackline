import React, { useState } from 'react';
import { ListTree, UserRoundCheck, PanelRightClose } from 'lucide-react';
import { useEditor } from '../../context/EditorContext';
import { FieldsTab } from './FieldsTab';
import { AutoFillTab } from './AutoFillTab';

type Tab = 'fields' | 'autofill';

/**
 * Right-hand side panel in Fill & Sign mode. "Fields" lists every box in page
 * order for direct editing; "Auto-fill" maps a saved local profile onto them.
 * Everything here works on in-memory state; nothing leaves the browser.
 */
export const FormPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { state, inspections } = useEditor();
  const [tab, setTab] = useState<Tab>('fields');
  const fieldCount = state.sources.reduce(
    (total, source) => total + (inspections.get(source.sourceId)?.formFields.length ?? 0), 0);

  const tabButton = (id: Tab, label: string, Icon: typeof ListTree) => (
    <button
      role="tab"
      aria-selected={tab === id}
      onClick={() => setTab(id)}
      className={`flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[10px] font-mono uppercase tracking-widest transition-colors cursor-pointer ${
        tab === id ? 'bg-white text-black' : 'text-white/60 hover:bg-white/10 hover:text-white'
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </button>
  );

  return (
    <aside
      aria-label="Form panel"
      className="flex w-[340px] xl:w-[380px] shrink-0 flex-col border-l border-white/10 bg-[#0b0b0e] text-white"
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[10px] font-mono uppercase tracking-[0.2em] text-white/50">Form</p>
          <p className="truncate text-xs text-white/80">
            {fieldCount === 0 ? 'No fillable boxes' : `${fieldCount} ${fieldCount === 1 ? 'box' : 'boxes'}`}
          </p>
        </div>
        <button
          onClick={onClose}
          className="rounded-full p-1.5 text-white/50 hover:bg-white/10 hover:text-white cursor-pointer"
          aria-label="Hide form panel"
          title="Hide form panel"
        >
          <PanelRightClose className="h-4 w-4" />
        </button>
      </div>
      <div role="tablist" aria-label="Form panel sections" className="flex gap-1 border-b border-white/10 px-3 py-2">
        {tabButton('fields', 'Fields', ListTree)}
        {tabButton('autofill', 'Auto-fill', UserRoundCheck)}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'fields' ? <FieldsTab /> : <AutoFillTab />}
      </div>
    </aside>
  );
};
