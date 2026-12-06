'use client';

import React from 'react';
import {
  IntelligenceWorkstationView,
  type IntelligenceWorkstationProps,
} from './IntelligenceWorkstationView';

export function KnowledgeGraphView(props: IntelligenceWorkstationProps) {
  return <IntelligenceWorkstationView {...props} />;
}
