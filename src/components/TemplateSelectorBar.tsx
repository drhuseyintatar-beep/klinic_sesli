import React from 'react';
import { CLINICAL_TEMPLATES } from '../../services/templateMergeEngine';
import { ClinicalTemplateId, TemplateMergeResult } from '../../shared/types';

interface TemplateSelectorBarProps {
  templateMerge: TemplateMergeResult;
  onSelectTemplate: (templateId: ClinicalTemplateId) => void;
}

export const TemplateSelectorBar: React.FC<TemplateSelectorBarProps> = ({
  templateMerge,
  onSelectTemplate,
}) => {
  return (
    <section
      style={{
        background: '#ffffff',
        border: '1px solid #bae6fd',
        borderRadius: 12,
        padding: '10px 14px',
        marginBottom: 14,
      }}
      data-testid="template-selector-bar"
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 8,
        }}
      >
        <div style={{ fontSize: 13 }}>
          📋 <strong>Aktif Klinik Şablon:</strong>{' '}
          <span
            style={{
              background: '#e0f2fe',
              color: '#0369a1',
              padding: '2px 9px',
              borderRadius: 999,
              fontWeight: 700,
            }}
            data-testid="active-template-badge"
          >
            {templateMerge.primaryTemplate.title} ({templateMerge.primaryTemplate.icd10Suggestion.code})
          </span>
          {templateMerge.secondaryTemplate && (
            <span style={{ marginLeft: 8, fontSize: 12, color: '#475569' }}>
              + Eşlik Eden: <strong>{templateMerge.secondaryTemplate.title}</strong>
            </span>
          )}
        </div>

        <div style={{ fontSize: 12, color: '#0f766e', fontWeight: 600 }}>
          {templateMerge.clinicalScore.name}: {templateMerge.clinicalScore.valueText}{' '}
          <code>{templateMerge.clinicalScore.tag}</code>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {CLINICAL_TEMPLATES.map((tpl) => {
          const isActive = tpl.id === templateMerge.primaryTemplateId;
          return (
            <button
              key={tpl.id}
              type="button"
              className={`btn ${isActive ? 'btn-primary' : ''}`}
              style={{ padding: '4px 10px', fontSize: 12 }}
              data-testid={`select-template-${tpl.id}`}
              onClick={() => onSelectTemplate(tpl.id)}
            >
              {tpl.title}
            </button>
          );
        })}
      </div>
    </section>
  );
};
