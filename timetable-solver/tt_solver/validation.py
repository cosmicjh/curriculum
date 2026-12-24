"""Input boundary for the timetable solver."""
from collections import Counter
from copy import deepcopy
import json
from .calendar import GRID, CELLS, DAYS, RT, FIRST_LAST, first_last_periods, periods_by_day, calendar_cells, parameter_defaults, ineligible_split_subjects

POLICY_RULE_IDS = (
    'leadFridayFirst', 'teacherAvailability', 'firstLastDays', 'dailyMin', 'dailyMax', 'lunchBreak', 'maxRun3',
    'subjectOncePerDay', 'artSplit', 'careerFridayFirst', 'dependents', 'subjectNonOverlap', 'blockTimeBan',
)

DEFAULT_OPTIONS = {
    'startLimit': 0,
    'weights': dict.fromkeys(('over4', 'run3', 'lunch', 'firstlast'), 1),
    'pairAllowList': [], 'gangsaDayCount': {}, 'blockTimeBan': {},
    'dependents': [
        {'subject': '스포츠과학', 'follows': ['음악감상과비평(2학년)', '미술감상과비평(2학년)']},
        {'subject': '공강(3학년)', 'follows': ['운동과건강(3학년)']},
    ],
}


def score_bounds(weights, hours, options=None):
    options = options or {}
    periods = first_last_periods(periods_by_day(calendar_cells(options)), options.get('firstLastDays', FIRST_LAST))
    span = sum(max(minimum, len(days)-minimum) for _,days,_,(minimum,_) in periods)
    bound = abs(int(weights.get('firstlast', 1))) * span
    bound += 16 * sum(abs(int(weights.get(key, 1))) for key in ('over4', 'lunch', 'run3'))
    return -bound, bound


def validate(model, overrides=None, limits=(1800, 600, 120)):
    errors = []
    m = deepcopy(model)
    if not isinstance(m, dict):
        return None, None, ['모델은 JSON 객체여야 합니다.']
    if m.get('_type') != '시간표_솔버모델' or type(m.get('_version')) is not int or m['_version'] != 1:
        errors.append('시간표_솔버모델 버전 1 JSON을 선택하세요.')
    for key in ('teachers', 'buja', 'gangsa', 'blocks', 'bans'):
        if not isinstance(m.get(key), list):
            errors.append(f'{key}: 필수 배열이 없습니다.')
    if errors:
        return None, None, errors
    if any(not isinstance(t, str) or not t.strip() for t in m['teachers']):
        return None, None, ['teachers: 교사 이름은 비어 있지 않은 문자열이어야 합니다.']
    if len(set(m['teachers'])) != len(m['teachers']):
        errors.append('teachers: 비어 있거나 중복된 교사 이름입니다.')
    options = deepcopy(DEFAULT_OPTIONS)
    for source in (m.get('options', {}), overrides or {}):
        if not isinstance(source, dict):
            errors.append('options는 객체여야 합니다.')
            continue
        options.update(source)
    if 'rules' in options:
        rules = options['rules']
        if not isinstance(rules, dict):
            errors.append('rules는 객체여야 합니다.')
        else:
            options['rules'] = {rule: rules.get(rule, True) for rule in POLICY_RULE_IDS}
            for rule, enabled in options['rules'].items():
                if type(enabled) is not bool:
                    errors.append(f'rules.{rule}: 불리언이어야 합니다.')
    for role in ('buja', 'gangsa'):
        if role in options:
            m[role] = options[role]
        if not isinstance(m[role], list) or any(t not in m['teachers'] for t in m[role]):
            errors.append(f'{role}: teachers에 있는 이름의 배열이어야 합니다.')
    options['buja'], options['gangsa'] = m['buja'], m['gangsa']
    start_limit = options.get('startLimit')
    if type(start_limit) not in (int, float) or not 0 <= start_limit <= 86400:
        errors.append('0단계 제한 시간은 0~86400초 숫자여야 합니다.')
    weights = options.get('weights')
    if not isinstance(weights, dict) or any(type(v) is not int or abs(v) > 1000000 for v in weights.values()):
        errors.append('가중치는 절댓값 1000000 이하 정수여야 합니다.')
    if not isinstance(options.get('pairAllowList'), list) or any(not isinstance(s, str) for s in options['pairAllowList']):
        errors.append('pairAllowList는 과목명 배열이어야 합니다.')
    gd = options.get('gangsaDayCount')
    if not isinstance(gd, dict) or any(t not in m['gangsa'] or type(n) is not int or not 1 <= n <= 5 for t, n in gd.items()):
        errors.append('강사 출근일수는 지정 강사의 1~5일 상한이어야 합니다.')
    deps = options.get('dependents')
    if not isinstance(deps, list) or any(not isinstance(d, dict) or not isinstance(d.get('subject'), str) or not isinstance(d.get('follows'), list) or any(not isinstance(s, str) for s in d['follows']) for d in deps):
        errors.append('dependents는 subject와 follows 배열을 가진 객체 배열이어야 합니다.')
    groups = options.get('nonOverlapGroups', [])
    if not isinstance(groups, list) or any(
        not isinstance(group, dict) or group.get('scope') not in ('grade', 'school')
        or not isinstance(group.get('subjects'), list)
        or any(not isinstance(s, str) for s in group['subjects'])
        or len(set(group['subjects'])) != len(group['subjects']) for group in groups
    ):
        errors.append('과목 시간 겹침 금지는 적용 범위(grade, school)와 중복 없는 과목명 배열을 가진 묶음 배열이어야 합니다.')
    elif (any(len(group['subjects']) < 2 for group in groups)
          and not (isinstance(options.get('rules'), dict) and options['rules'].get('subjectNonOverlap') is False)):
        errors.append('과목 시간 겹침 금지 묶음마다 과목을 2개 이상 선택하세요.')

    def is_int(n):
        return type(n) is int or type(n) is float and n.is_integer()

    def pairs(items, grid, *, unique=True):
        return (isinstance(items, list)
                and all(isinstance(c, (list, tuple)) and len(c) == 2
                        and all(is_int(n) for n in c) and tuple(c) in grid for c in items)
                and (not unique or len(set(map(tuple, items))) == len(items)))

    def integer_cells(items):
        return [[int(d), int(p)] for d,p in items]

    calendar = CELLS
    if 'calendar' in options:
        cs = options['calendar']
        if not pairs(cs, GRID) or not cs:
            errors.append('수업 칸은 중복 없는 [요일 0~4, 교시 1~7] 배열이어야 합니다. 최소 한 칸을 선택하세요.')
        else:
            selected = set(map(tuple, cs))
            calendar = [cell for cell in GRID if cell in selected]
            options['calendar'] = [list(cell) for cell in calendar]

    bt = options.get('blockTimeBan')
    if not isinstance(bt, dict) or any(not pairs(cs, calendar, unique=False) for cs in bt.values()):
        errors.append('블록 금지 칸은 블록별 수업 칸 배열이어야 합니다.')
    else:
        options['blockTimeBan'] = {name:integer_cells(dict.fromkeys(map(tuple, cs))) for name,cs in bt.items()}
    if not isinstance(limits, (list, tuple)) or len(limits) != 3 or any(type(n) not in (int, float) or not 0 <= n <= 86400 for n in limits):
        errors.append('단계 제한 시간은 0~86400초 숫자 3개여야 합니다.')
    options['limits'] = list(limits) if isinstance(limits, (list, tuple)) else []
    flags = m.get('flags', [])
    if not isinstance(flags, list) or any(not isinstance(f, str) for f in flags):
        errors.append('flags는 문자열 배열이어야 합니다.')
    elif any('배치 초과' in f for f in flags):
        errors.append('배치 초과: 교과배당표의 블록·교사 시수 합을 블록 길이 이내로 수정한 뒤 새 JSON을 내보내세요.')
    lengths, sums, totals = {}, Counter(), Counter()
    ids = set()
    for kind in ('blocks', 'bans'):
        for i, row in enumerate(m[kind]):
            label = f'{kind}[{i}]'
            keys = ('grade', 'subject', 'teacher', 'hours') + (('block', 'blockLen', 'div') if kind == 'blocks' else ('cls',))
            if not isinstance(row, dict) or any(k not in row for k in keys):
                errors.append(label + (': 분반 세부코드(div)가 없습니다. 최신 웹 도구에서 교과배당표를 다시 올리고 새 모델 JSON을 내보내세요.' if isinstance(row, dict) and kind == 'blocks' and 'div' not in row else ': 필수 필드가 없습니다.'))
                continue
            row.setdefault('rowId', f'{kind}:{i}')
            rid = row['rowId']
            if not isinstance(rid, str) or not rid or rid in ids:
                errors.append(label + ': rowId는 고유한 문자열이어야 합니다.')
            else:
                ids.add(rid)
            if row['grade'] not in ('1', '2', '3') or row['teacher'] not in m['teachers'] or any(not isinstance(row[k], str) or not row[k] for k in ('subject', 'teacher') + (('block', 'div') if kind == 'blocks' else ('cls',))):
                errors.append(label + ': 학년·교사·과목·학급/분반을 확인하세요.')
                continue
            if type(row['hours']) is not int or not 1 <= row['hours'] <= 1000:
                errors.append(label + ': 시수는 1~1000 정수여야 합니다.')
                continue
            totals[row['teacher']] += row['hours']
            if kind == 'blocks':
                k = (row['grade'], row['block'])
                n = row['blockLen']
                if type(n) is not int or not 1 <= n <= 5:
                    errors.append(label + ': blockLen은 1~5 정수여야 합니다.')
                    continue
                if k in lengths and lengths[k] != n:
                    errors.append(label + ': blockLen 불일치')
                lengths[k] = n
                sums[(k, 'teacher', row['teacher'])] += row['hours']
                sums[(k, 'section', row['div'], row['subject'])] += row['hours']
            elif 'art' in row and type(row['art']) is not bool:
                errors.append(label + ': art는 불리언이어야 합니다.')
    for key, count in sums.items():
        if count > lengths[key[0]]:
            errors.append(f'{key[0]}: 교사 또는 (div, 과목) 합이 blockLen을 초과합니다.')
    if not errors:
        defaults = parameter_defaults(m, calendar)
        allowed_subjects = {r['subject'] for r in m['bans']}

        def subjects(items):
            return isinstance(items, list) and all(isinstance(sub, str) and sub in allowed_subjects for sub in items)

        def interval(ns):
            return isinstance(ns, list) and len(ns) == 2 and all(is_int(n) and 0 <= n <= 5 for n in ns) and ns[0] <= ns[1]

        lead = options.get('leadExclusion', defaults['leadExclusion'])
        if not isinstance(lead, dict) or not pairs(lead.get('cells'), calendar) or not subjects(lead.get('exceptSubjects')):
            errors.append('부장 제외 칸과 예외 반수업 과목을 확인하세요.')
        elif 'leadExclusion' in options:
            options['leadExclusion'] = dict(lead, cells=integer_cells(lead['cells']))
        if 'firstLastDays' in options:
            days = options['firstLastDays']
            if not isinstance(days, dict) or not interval(days.get('first')) or not interval(days.get('last')):
                errors.append('1·7교시 일수는 각각 0~5의 최소·최대 순서여야 합니다.')
            else:
                options['firstLastDays'] = {k:list(map(int,days[k])) for k in ('first','last')}
        minimum = options.get('dailyMin', defaults['dailyMin'])
        maxima = options.get('dailyMax', defaults['dailyMax'])
        valid_min = is_int(minimum) and 0 <= minimum <= 7
        valid_max = isinstance(maxima, list) and len(maxima) == 5 and all(is_int(n) and 0 <= n <= 7 for n in maxima)
        if not valid_min:
            errors.append('하루 최소 시수는 0~7 정수여야 합니다.')
        elif 'dailyMin' in options:
            options['dailyMin'] = int(minimum)
        if not valid_max:
            errors.append('요일별 최대 시수는 0~7 정수 5개여야 합니다.')
        elif 'dailyMax' in options:
            options['dailyMax'] = list(map(int,maxima))
        rules = options.get('rules', {})
        if 'splitSubjects' in options:
            split = options['splitSubjects']
            if not subjects(split):
                errors.append('2+1 과목은 반수업 과목명 배열이어야 합니다.')
            elif split and rules.get('artSplit', True):
                ineligible = ineligible_split_subjects(m['bans'])
                for sub in dict.fromkeys(split):
                    if sub in ineligible:
                        errors.append(f'{sub}: 2+1 과목의 학급·교사별 반수업은 주 3시간이어야 합니다.')
        fixed = options.get('fixedPlacements', defaults['fixedPlacements'])
        if not isinstance(fixed, list) or any(not isinstance(r, dict) or not pairs(r.get('cells'), calendar)
                or not any(b['grade'] == r.get('grade') and b['subject'] == r.get('subject') for b in m['bans']) for r in fixed):
            errors.append('고정 배치의 학년, 반수업 과목과 수업 칸을 확인하세요.')
        else:
            if 'fixedPlacements' in options:
                options['fixedPlacements'] = [dict(r, cells=integer_cells(r['cells'])) for r in fixed]
            if rules.get('careerFridayFirst', True):
                for r in fixed:
                    if not r['cells']:
                        errors.append(f"{r['grade']}학년 {r['subject']}: 고정 배치 칸이 수업 칸 안에 없습니다.")
        available = options.get('teacherAvailability', {})
        if not isinstance(available, dict) or any(t not in m['teachers'] or not pairs(cs, calendar) for t,cs in available.items()):
            errors.append('교사별 배치 가능 칸은 등록 교사별 수업 칸 배열이어야 합니다.')
        else:
            if 'teacherAvailability' in options:
                options['teacherAvailability'] = {teacher:integer_cells(cs) for teacher,cs in available.items()}
            if rules.get('teacherAvailability', True):
                for teacher, cells in available.items():
                    if not cells and teacher in totals:
                        errors.append(f'{teacher}: 배치 가능 칸이 수업 칸 안에 없습니다.')
        if not errors and 'teacherDayHours' in options:
            hours = options['teacherDayHours']
            if not isinstance(hours, dict) or any(
                t not in available or not isinstance(ns, list) or len(ns) != 5
                or any(n is not None and (not is_int(n) or not 0 <= n <= 7) for n in ns)
                for t, ns in hours.items()
            ):
                errors.append('요일별 수업 시간은 배치 가능 칸에 등록한 교사별 0~7 정수 또는 null 5개여야 합니다.')
            else:
                options['teacherDayHours'] = {
                    t: [None if n is None else int(n) for n in ns]
                    for t, ns in hours.items() if any(n is not None for n in ns)
                }
                if rules.get('teacherAvailability', True):
                    grades = {t:set() for t in options['teacherDayHours']}
                    for row in m['blocks'] + m['bans']:
                        if row['teacher'] in grades:
                            grades[row['teacher']].add(row['grade'])
                    active_days = {d for d,p in calendar}
                    for t in m['teachers']:
                        if t not in grades:
                            continue
                        ns = options['teacherDayHours'][t]
                        times = [set() for day in DAYS]
                        for d,p in available[t]:
                            times[int(d)].update(RT[g][int(p)] for g in grades[t])
                        for d,n in enumerate(ns):
                            if n is not None and n > len(times[d]):
                                errors.append(f'{t} {DAYS[d]}요일: 지정한 수업 시간이 배치 가능한 실시간 수를 초과합니다.')
                        total = sum(n for n in ns if n is not None)
                        if total > totals[t]:
                            errors.append(f'{t}: 지정한 요일별 수업 시간 합이 주 시수를 초과합니다.')
                        elif total != totals[t] and all(ns[d] is not None for d in active_days):
                            errors.append(f'{t}: 수업 칸이 있는 모든 요일의 지정 시간 합이 주 시수와 다릅니다.')
        if not errors and rules.get('teacherAvailability', True):
            for t,cells in available.items():
                if t in m['gangsa']:
                    continue
                days = {d for d,p in cells}
                if len(days) > totals[t]:
                    errors.append(f'{t}: 체크한 요일 수가 주 시수를 초과합니다.')
                for d,n in enumerate(options.get('teacherDayHours', {}).get(t, ())):
                    if n == 0 and d in days:
                        errors.append(f'{t} {DAYS[d]}요일: 체크한 요일의 수업 시간은 0으로 지정할 수 없습니다.')
        if not errors and rules.get('dailyMin', True) and rules.get('dailyMax', True):
            restricted = available if rules.get('teacherAvailability', True) else {}
            if any(teacher not in m['gangsa'] and teacher not in restricted for teacher in totals):
                active_days = {d for d,p in calendar}
                for d,day in enumerate(DAYS):
                    if d in active_days and minimum > maxima[d]:
                        errors.append(f'{day}요일: 하루 최소 시수가 요일별 최대 시수보다 큽니다.')
    classes = m.get('classes')
    if classes is not None:
        if not isinstance(classes, dict) or any(g not in ('1', '2', '3') or type(n) is not int or not 0 <= n <= 100 for g, n in classes.items()):
            errors.append('classes는 학년별 학급 수 객체여야 합니다.')
        elif not errors:
            for row in m['blocks']:
                if classes.get(row['grade']) == 0:
                    errors.append('이동수업의 학년에 학급이 없습니다.')
            for row in m['bans']:
                if row['grade'] not in classes or row['cls'] not in [str(i) for i in range(1, classes[row['grade']]+1)]:
                    errors.append('반수업의 학급이 classes에 없습니다.')
            for g, count in classes.items():
                block_hours = sum(n for (grade, _), n in lengths.items() if grade == g)
                for cls in range(1, count+1):
                    h = sum(r['hours'] for r in m['bans'] if r['grade'] == g and r['cls'] == str(cls))
                    if h + block_hours != len(calendar):
                        errors.append(f'{g}-{cls}: 주간 합 {h + block_hours}, {len(calendar)}이어야 합니다.')
    m['teacherTotal'] = dict(totals)
    return m, options, errors


def result_parameters(model, options):
    def canonical(k, value):
        if isinstance(value, list):
            items = [canonical('', item) for item in value]
            if k in ('dailyMax','first','last') or all(type(n) in (int,float) for n in value):
                return items
            return sorted(set(json.dumps(item, sort_keys=True) for item in items))
        if isinstance(value, dict):
            return {key:canonical(key, item) for key,item in value.items()}
        return value

    result = dict(options)
    for key, default in parameter_defaults(model, calendar_cells(options)).items():
        if key not in options:
            continue
        if canonical(key, options[key]) == canonical(key, default):
            del result[key]
    if 'rules' in result:
        result['rules'] = {k:v for k,v in result['rules'].items()
                           if k not in ('teacherAvailability', 'subjectNonOverlap') or v is not True}
    return result
