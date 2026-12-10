export const RULE_CATEGORIES=[
  {id:'required',name:'필수 규칙'},
  {id:'roles',name:'교사 역할'},
  {id:'work',name:'교사 근무 규칙'},
  {id:'placement',name:'과목·블록 배치'},
  {id:'weights',name:'불편 가중치'},
];

export const REQUIRED_RULES=[
  '교사 실제 시간 중복 금지',
  '학급 31칸 빈칸·중복 없음',
  '블록 하루 1회·같은 학년 블록 중복 금지',
  '같은 세부분반·과목 슬롯 중복 금지',
  '배당 시수 일치',
];

export const POLICY_RULES=[
  {id:'leadFridayFirst',category:'roles',name:'부장 금요일 1교시 제외',description:'반수업에 적용합니다. 진로 과목은 예외입니다.',default:true},
  {id:'firstLastDays',category:'work',name:'1·7교시 각 2~3일',description:'1교시는 화~금, 7교시는 월·화·목·금 기준입니다.',default:true},
  {id:'dailyMin',category:'work',name:'하루 최소 시수',description:'매일 2시간 이상 배치합니다.',default:true},
  {id:'dailyMax',category:'work',name:'하루 최대 시수',description:'월 4·화 5·수 3·목 5·금 5시간까지 배치합니다.',default:true},
  {id:'lunchBreak',category:'work',name:'점심 보장',description:'같은 날 1·2학년 4교시와 3학년 4교시를 함께 맡지 않습니다.',default:true},
  {id:'maxRun3',category:'work',name:'최대 3연강',description:'점심시간을 사이에 둔 수업도 연강으로 셉니다.',default:true},
  {id:'subjectOncePerDay',category:'placement',name:'같은 과목 하루 1회',description:'일반교사 반수업에 적용합니다. 허용 과목은 교시 차이 3 이상으로 하루 2회까지 배치합니다.',default:true},
  {id:'artSplit',category:'placement',name:'미술 2시간 연강 + 다른 날 1시간',description:'4교시와 5교시는 미술 연강에서 제외합니다.',default:true},
  {id:'careerFridayFirst',category:'placement',name:'3학년 진로 금요일 1교시',description:'3학년 진로 반수업을 금요일 1교시에 배치합니다.',default:true},
  {id:'dependents',category:'placement',name:'종속 과목',description:'주과목과 따르는 과목을 같은 시간에 배치하지 않습니다.',default:true},
  {id:'blockTimeBan',category:'placement',name:'블록 금지 칸',description:'선택한 칸에 해당 블록을 배치하지 않습니다.',default:true},
];
