"""School calendar (display periods and actual time slots)."""
from collections import Counter

PBD = {0: [2,3,4,5,6,7], 1: [1,2,3,4,5,6,7], 2: [1,2,3,4], 3: [1,2,3,4,5,6,7], 4: [1,2,3,4,5,6,7]}
RT = {g: {1:1,2:2,3:3,4:(5 if g == '3' else 4),5:6,6:7,7:8} for g in ('1','2','3')}
CELLS = [(d,p) for d, ps in PBD.items() for p in ps]
DAYS = ['월','화','수','목','금']


GRID = [(d,p) for d in range(5) for p in range(1,8)]
DAILY_MAX = [4,5,3,5,5]
FIRST_LAST = {'first':[2,3], 'last':[2,3]}


def calendar_cells(options):
    return [tuple(cell) for cell in options.get('calendar', CELLS)]


def periods_by_day(cells):
    return {d:[p for day,p in cells if day == d] for d in range(5)}


def real_periods(periods):
    return [rt for p in periods for rt in ((4,5) if p == 4 else (RT['1'][p],))]


def first_last_periods(by_day, first_last):
    return [(tag,[d for d,ps in by_day.items() if p in ps],rt,first_last[name])
            for tag,p,rt,name in (('f1',1,1,'first'), ('f7',7,8,'last'))]


def ineligible_split_subjects(bans):
    grouped_hours = Counter()
    for row in bans:
        group = (row['subject'], row['grade'], row['cls'], row['teacher'])
        grouped_hours[group] += row['hours']
    return {sub for (sub,*_), n in grouped_hours.items() if n != 3}


def parameter_defaults(model, cells=CELLS):
    friday = [[4,1]] if (4,1) in cells else []
    bans = model['bans']
    ineligible = ineligible_split_subjects(bans)
    career = dict.fromkeys(r['subject'] for r in bans if r['grade'] == '3' and '진로' in r['subject'])
    return dict(
        calendar=[list(cell) for cell in CELLS],
        leadExclusion=dict(cells=friday, exceptSubjects=list(dict.fromkeys(r['subject'] for r in bans if '진로' in r['subject']))),
        firstLastDays=FIRST_LAST, dailyMin=2, dailyMax=DAILY_MAX,
        splitSubjects=list(dict.fromkeys(r['subject'] for r in bans if r.get('art') is True and r['subject'] not in ineligible)),
        fixedPlacements=[dict(grade='3', subject=sub, cells=friday) for sub in career],
        teacherAvailability={}, teacherDayHours={}, nonOverlapGroups=[],
    )
