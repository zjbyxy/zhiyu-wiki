import { OllamaPicker } from './setup';
import React from 'react';
import { modelProviders, providerFor } from './model-providers';
import './provider-picker.css';

export function ProviderPicker({
  baseUrl,
  model,
  onSelect,
  disabled = false
}: {
  disabled?: boolean;
  baseUrl: string;
  model: string;
  onSelect: (baseUrl: string, model: string) => void;
}) {
  const selected = providerFor(baseUrl, model);
  return (
    <div className="provider-picker">
      <div className="provider-heading">
        <h4>选择模型服务商</h4>
        <small>点击自动填写地址和模型，再填入对应 API 密钥</small>
      </div>
      <div className="provider-options" role="group" aria-label="模型服务商">
        {modelProviders.map((p) => (
          <button
            disabled={disabled}
            type="button"
            key={p.id}
            className={'provider-option ' + (selected?.id === p.id ? 'active' : '')}
            aria-pressed={selected?.id === p.id}
            onClick={() => onSelect(p.baseUrl, p.model)}
          >
            <strong>{p.name}</strong>
            <small>{p.model}</small>
          </button>
        ))}
        <button
          disabled={disabled}
          type="button"
          className={'provider-option custom ' + (!selected ? 'active' : '')}
          aria-pressed={!selected}
          onClick={() => {
            if (selected) onSelect('', '');
          }}
        >
          <strong>自定义</strong>
          <small>其他兼容服务</small>
        </button>
      </div>
      <p className="provider-note">
        {selected
          ? `${selected.note}。地址和模型已填好，也可以手动修改。`
          : '可手动填写其他兼容服务或本机模型的地址和模型名称。'}
      </p>
      {selected && (
        <button
          type="button"
          className="text-button"
          onClick={() => void window.wiki.invoke('link.external', { url: selected.docs })}
        >
          查看{selected.name}官方接入说明 ↗
        </button>
      )}
      <OllamaPicker disabled={disabled} onSelect={onSelect} />
      <p className="provider-key-note">
        切换服务地址后，请填写对应服务商的密钥；已保存的密钥不会跨地址使用。
      </p>
    </div>
  );
}
