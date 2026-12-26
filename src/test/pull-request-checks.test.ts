import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

// .github/workflows/checks.yml runs code from pull requests that nobody has read yet.
const FOLDER = '.github/workflows'
const files = fs.readdirSync(FOLDER)
const withoutComments = (name: string) => fs.readFileSync(`${FOLDER}/${name}`, 'utf8').replace(/(^|\s)#.*$/gm, '')
const checks = withoutComments('checks.yml')

describe('the checks of a pull request', () => {
  it('no workflow runs foreign code with the rights of this repository', () => {
    for (const f of files) expect(withoutComments(f), f).not.toMatch(/pull_request_target|workflow_run/)
  })

  it('have no secrets and can only read', () => {
    expect(checks).not.toMatch(/secrets\b|github\.token|GITHUB_TOKEN|id-token|environment:/)
    expect(checks.match(/permissions:/g)).toHaveLength(1)
    expect(checks).toMatch(/^permissions:\n {2}contents: read\n(?! )/m)
    expect(checks.match(/actions\/checkout@/g)?.length).toBe(checks.match(/persist-credentials: false/g)?.length)
    expect(checks).not.toMatch(/actions\/(cache|upload-artifact)|package-manager-cache: true/)
  })

  it('never put text from the pull request into a command', () => {
    expect(checks).not.toMatch(/github\.(event|head_ref)/)
  })

  it('use only actions of GitHub, fixed to one commit, and packages without their install scripts', () => {
    for (const f of files) for (const [, action] of withoutComments(f).matchAll(/uses:\s*(\S+)/g)) expect(action).toMatch(/^actions\/[\w-]+@[0-9a-f]{40}$/)
    for (const [line] of checks.matchAll(/npm (ci|install)\b.*/g)) expect(line).toContain('--ignore-scripts')
  })

  it('the last job waits for all others, so that one name is enough to protect the branch', () => {
    const jobs = [...checks.slice(checks.indexOf('\njobs:')).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1])
    const needs = /needs: \[(.*)\]/.exec(checks)![1].split(', ')
    expect(jobs).toEqual([...needs, 'all'])
    expect(checks).toContain(`"${needs.map(() => 'success').join(' ')}"`)
    expect(checks).toMatch(/if: always\(\)/)
  })
})
