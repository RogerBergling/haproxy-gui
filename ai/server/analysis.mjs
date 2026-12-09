import { analyzeConfig } from '../../public/assets/js/config/analyzer.js'
import { parseConfig } from '../../public/assets/js/config/parser.js'

const MAX_FINDINGS = 200

export function analyzeConfigText(text) {
  const model = parseConfig(text)
  const analysis = analyzeConfig(model)
  const findings = analysis.findings.slice(0, MAX_FINDINGS).map((finding) => ({
    id: finding.id,
    severity: finding.severity,
    category: finding.category,
    title: finding.title,
    detail: finding.detail,
    why: finding.why,
    fix: finding.fix,
    section: finding.section,
    line: finding.line,
    versionImpact: finding.versionImpact || null,
  }))

  return {
    stats: model.stats,
    issues: model.issues.map((issue) => ({
      severity: issue.severity,
      code: issue.code,
      message: issue.message,
      line: issue.line,
      section: issue.section || '',
    })),
    score: analysis.score,
    grade: analysis.grade,
    counts: analysis.counts,
    categories: analysis.categories,
    findings,
    findingsTruncated: analysis.findings.length > findings.length,
    sections: model.sections
      .filter((section) => ['global', 'defaults', 'frontend', 'backend', 'listen'].includes(section.type))
      .map((section) => ({
        type: section.type,
        name: section.name,
        line: section.line,
        endLine: section.endLine,
        mode: section.mode,
        effectiveMode: section.effectiveMode,
        binds: section.binds.map((bind) => bind.raw),
        servers: section.servers.length,
        acls: section.acls.length,
        rules: section.rules.length,
      })),
  }
}
