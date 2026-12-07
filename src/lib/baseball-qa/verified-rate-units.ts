// Reviewed dictionary data, not player records. Keep the subject intact:
// aliases describe a unit, never an arbitrary prefix containing that unit.
export const VERIFIED_RATE_UNITS = {
  term: '타율 단위',
  aliases: ['할', '푼', '리', '할푼리'].flatMap(unit =>
    ['', '타율', '타율의', '타율에서', '야구', '야구에서'].flatMap(prefix =>
      ['', ' 뜻', '의 뜻', ' 의미', '의 의미', `${unit.endsWith('리') ? '가' : '이'} 뭘 뜻해`]
        .map(suffix => `${prefix}${unit}${suffix}`))),
  answer: '타율에서 할·푼·리는 각각 소수 첫째·둘째·셋째 자리입니다. 1할은 타율 0.100, 1푼은 0.010, 1리는 0.001입니다. 예를 들어 10타수 3안타인 3할은 0.300입니다.',
};
