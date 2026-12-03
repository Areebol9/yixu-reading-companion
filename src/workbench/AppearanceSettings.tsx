import { useId } from 'react';
import type { CSSProperties } from 'react';
import { themeColors, themePresets } from './appearance.ts';
import type { ThemeId, useAppearance } from './appearance.ts';
import { Dialog } from './components.tsx';
import { Icon } from './icons.tsx';
import { interfaceLanguage, t } from './i18n.ts';
import './appearance-settings.css';

export function AppearanceSettings({ appearance, onClose }: {
  appearance: ReturnType<typeof useAppearance>;
  onClose: () => void;
}) {
  const name = useId();
  const { value, status, save, retry } = appearance;
  const unavailable = status === 'loading' || status === 'load-error';
  const language = interfaceLanguage();

  return <Dialog title={t("主题")} onClose={onClose}>
    <fieldset className="appearance-theme-list" disabled={unavailable} data-illustrations={value.illustrations ? 'on' : 'off'}>
      <legend className="appearance-visually-hidden">{t("选择主题")}</legend>
      {(Object.keys(themePresets) as ThemeId[]).map(theme => {
        const preset = themePresets[theme];
        const colors = themeColors(theme) as CSSProperties;
        return <label className="appearance-theme-option" key={theme}>
          <input className="appearance-visually-hidden" type="radio" name={name} value={theme} checked={value.theme === theme}
            onChange={() => void save({ ...value, theme })} />
          <span className="appearance-theme-card">
            <span className="appearance-theme-sample" style={colors} aria-hidden="true">
              <span className="appearance-preview-title"><i /><i /><i /></span>
              <span className="theme-preview-art" data-theme={theme}><i /><i /><i /></span>
              <span className="appearance-preview-page"><i /><i /><i /><i /></span>
              <span className="appearance-preview-chat"><i /><i /><i /></span>
            </span>
            <span className="appearance-theme-label">
              <span>{language === 'en' ? preset.nameEn : preset.nameZh}</span>
              <Icon name="check" size={15} />
            </span>
          </span>
        </label>;
      })}
    </fieldset>
    <label className="appearance-illustration-setting">
      <span>{t("显示侧栏插画")}</span>
      <input className="appearance-visually-hidden" role="switch" type="checkbox" checked={value.illustrations} disabled={unavailable}
        onChange={event => void save({ ...value, illustrations: event.currentTarget.checked })} />
      <span className="appearance-switch" aria-hidden="true" />
    </label>
    {status === 'loading' && <p className="appearance-status" role="status">{t("正在读取主题设置…")}</p>}
    {status === 'saving' && <p className="appearance-visually-hidden" role="status">{t("正在保存…")}</p>}
    {(status === 'load-error' || status === 'save-error') && <div className="appearance-error">
      <p role="alert">{status === 'load-error' ? t("暂时无法读取主题设置。") : t("本次更改已显示，暂时无法保存。")}</p>
      <button type="button" className="btn btn-outline btn-small" onClick={retry}>{t("重试")}</button>
    </div>}
  </Dialog>;
}
