import { useMemo, useState } from 'react';
import type { GradeItem, TrackType } from '../../shared/types.ts';

interface SingleGradePickerProps {
  grades: GradeItem[];
  value: string;
  onChange: (gradeId: string) => void;
  label?: string;
}

export function SingleGradePicker({ grades, value, onChange, label = 'الصف الدراسي' }: SingleGradePickerProps) {
  const selected = grades.find((g) => g.id === value);
  const [track, setTrack] = useState<TrackType>(selected?.track ?? 'general');

  const grouped = useMemo(() => {
    const filtered = grades.filter((g) => g.track === track);
    const stages = new Map<string, GradeItem[]>();
    for (const g of filtered) {
      const list = stages.get(g.stage_ar) ?? [];
      list.push(g);
      stages.set(g.stage_ar, list);
    }
    return Array.from(stages.entries());
  }, [grades, track]);

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-sm font-medium text-[#0F1F2E]">{label}</label>
        <div className="inline-flex items-center gap-1 p-1 bg-[#F1F4F8] rounded-lg">
          <button
            type="button"
            onClick={() => {
              setTrack('general');
              if (selected?.track !== 'general') onChange('');
            }}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              track === 'general' ? 'bg-white text-[#0F1F2E] shadow-sm' : 'text-[#4D6073] hover:text-[#0F1F2E]'
            }`}
          >
            التعليم العام
          </button>
          <button
            type="button"
            onClick={() => {
              setTrack('azhar');
              if (selected?.track !== 'azhar') onChange('');
            }}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              track === 'azhar' ? 'bg-white text-[#8F6320] shadow-sm' : 'text-[#4D6073] hover:text-[#0F1F2E]'
            }`}
          >
            الأزهري
          </button>
          <button
            type="button"
            onClick={() => {
              setTrack('baccalaureate');
              if (selected?.track !== 'baccalaureate') onChange('');
            }}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              track === 'baccalaureate' ? 'bg-white text-[#0C5E6B] shadow-sm' : 'text-[#4D6073] hover:text-[#0F1F2E]'
            }`}
          >
            البكالوريا
          </button>
        </div>
      </div>

      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
        className="w-full h-11 px-3 rounded-lg border border-[#DCE3EC] bg-white text-sm text-[#0F1F2E] focus:border-[#0C5E6B] focus:outline-none"
      >
        <option value="">اختر الصف الدراسي...</option>
        {grouped.map(([stageLabel, items]) => (
          <optgroup key={stageLabel} label={stageLabel}>
            {items.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name_ar}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

interface MultiGradePickerProps {
  grades: GradeItem[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}

export function MultiGradePicker({ grades, selectedIds, onChange }: MultiGradePickerProps) {
  const [track, setTrack] = useState<'all' | TrackType>('all');
  const set = useMemo(() => new Set(selectedIds), [selectedIds]);

  const toggle = (id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(Array.from(next));
  };

  const groups = useMemo(() => {
    const filtered = track === 'all' ? grades : grades.filter((g) => g.track === track);
    const map = new Map<string, GradeItem[]>();
    for (const g of filtered) {
      const key = `${g.track_ar} — ${g.stage_ar}`;
      const list = map.get(key) ?? [];
      list.push(g);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [grades, track]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-[#0F1F2E]">
          الصفوف المستهدفة ({selectedIds.length} محدد)
        </span>
        <div className="inline-flex items-center gap-1 p-1 bg-[#F1F4F8] rounded-lg">
          {([
            ['all', 'الكل'],
            ['general', 'عام'],
            ['azhar', 'أزهري'],
            ['baccalaureate', 'بكالوريا'],
          ] as const).map(([key, text]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTrack(key)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                track === key ? 'bg-white text-[#0F1F2E] shadow-sm' : 'text-[#4D6073] hover:text-[#0F1F2E]'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
      </div>

      <div className="max-h-60 overflow-y-auto border border-[#DCE3EC] rounded-lg p-3 bg-[#F8F9FB] space-y-4">
        {groups.map(([groupLabel, items]) => (
          <div key={groupLabel} className="space-y-2">
            <div className="text-xs font-semibold text-[#4D6073]">{groupLabel}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {items.map((g) => (
                <label
                  key={g.id}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-md border text-xs cursor-pointer transition-colors ${
                    set.has(g.id)
                      ? 'bg-[#EAF3F5] border-[#0C5E6B] text-[#0F1F2E] font-medium'
                      : 'bg-white border-[#DCE3EC] text-[#4D6073] hover:text-[#0F1F2E]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={set.has(g.id)}
                    onChange={() => toggle(g.id)}
                    className="accent-[#0C5E6B]"
                  />
                  <span className="truncate">{g.name_ar}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
