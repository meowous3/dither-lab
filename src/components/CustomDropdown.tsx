import { useState, useRef, useEffect, type ReactNode } from 'react';

interface DropdownItem {
  label: string;
  value: string;
  right?: ReactNode;
  swatches?: string[]; // hex colors to show as preview
}

interface DropdownGroup {
  label: string;
  items: DropdownItem[];
}

interface CustomDropdownProps {
  placeholder: string;
  groups: DropdownGroup[];
  onSelect: (value: string) => void;
}

export function CustomDropdown({ placeholder, groups, onSelect }: CustomDropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  return (
    <div className="custom-dropdown" ref={ref}>
      <button className="custom-dropdown-trigger" onClick={() => setOpen(!open)}>
        {placeholder}
        <span className="custom-dropdown-arrow">{open ? '\u25B4' : '\u25BE'}</span>
      </button>
      {open && (
        <div className="custom-dropdown-menu">
          {groups.map((group) => (
            group.items.length > 0 && (
              <div key={group.label} className="custom-dropdown-group">
                <div className="custom-dropdown-group-label">{group.label}</div>
                {group.items.map((item) => (
                  <div
                    key={item.value}
                    className="custom-dropdown-item"
                    onClick={() => { onSelect(item.value); setOpen(false); }}
                  >
                    {item.swatches && (
                      <span className="custom-dropdown-swatches">
                        {item.swatches.slice(0, 6).map((c, i) => (
                          <span key={i} className="custom-dropdown-swatch" style={{ backgroundColor: c }} />
                        ))}
                      </span>
                    )}
                    <span className="custom-dropdown-label">{item.label}</span>
                    {item.right && (
                      <span className="custom-dropdown-right" onClick={(e) => e.stopPropagation()}>
                        {item.right}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )
          ))}
        </div>
      )}
    </div>
  );
}
