import { checkedProse } from "../answer-check";
import { quantityEvidence } from "../verified-quantities";

const amounts=quantityEvidence({content:"Тариф 3800 ₽. Билет 1300 ₽. Заказ 200 ₽ отменён.",offset:0,hasMore:false});
const evidence={amounts,readCount:2,files:[],incomplete:false,negative:false};
test.each([
  "Сумма за билеты 1300 ₽. Всего 5100 рублей.",
  "Если цена останется прежней, за два месяца всего 7600 рублей.",
  "Фраза «всего 6000 ₽» неверна.",
  "Не все подтверждают повышение цены.",
  "Вероятно, рейс отложили из-за ветра.",
  "По словам диспетчера, рейс отложили из-за ветра.",
  "Сумма 6200 ₽ указана ошибочно.",
  "Всего 6500 рублей?",
  "Оба документа подтверждают стоимость.",
])("keeps qualified or supported statements — %s",text=>{
  expect(checkedProse(text,evidence)).toBe(text);
});
test.each(["Итого 5300 ₽.","Общая сумма 6 000 рублей.","Всего 51 €. [[N1:0-5]]",
  "Оплачено 200 ₽.","Всего **5000 руб.**","Подтверждено 5,1 кг."])("catches unsupported amounts — %s",text=>{
  const result=checkedProse("Тариф 3800 ₽. "+text,evidence);
  expect(result).toMatch(/^Тариф 3800 ₽\.\n\nИтог не подтверждён/u);
  expect(result).not.toContain(text);
});
test("distinguishes chronology, opposition and limits without gating an ordinary conversation",()=>{
  const text="Лампа погасла из-за сырости.";
  expect(checkedProse(text,{...evidence,readCount:0})).toBe(text);
  expect(checkedProse(text,evidence)).toContain("не доказывает");
  expect(checkedProse("Оба отчёта подтверждают вывод.",{...evidence,negative:true})).toContain("не подтверждён");
  expect(checkedProse("Прочитал всё полностью.",{...evidence,incomplete:true})).toContain("часть");
});
