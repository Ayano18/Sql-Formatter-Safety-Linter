// @ts-check

export const SAMPLES = [
  {
    name: 'Unpaid invoices',
    sql: "select * from invoices where tenant_id=4 and status='unpaid' or status='overdue' and deleted_at!=NULL order by created_at desc;",
  },
  {
    name: 'Dangerous cleanup script',
    sql: `-- monthly cleanup
update users set is_active=0;delete from sessions where 1=1;
drop table if exists audit_log;truncate table job_queue;`,
  },
  {
    name: 'Query pasted from JavaScript',
    sql: "select id,name,email from users where name like '%${search}%' and role='${role}' order by name",
  },
  {
    name: 'Orders table and insert',
    sql: "create table orders(id int unsigned auto_increment primary key,user_id int not null,total_amount float not null,`status` varchar(20) default 'new',foreign key(user_id) references users(id) on delete cascade);insert into orders values(1,42,19.99,'new'),(2,7,5.50,'paid');",
  },
  {
    name: 'Clean report with a subquery',
    sql: "select c.id,c.name,count(o.id) as orders,sum(o.total) as spent from customers c left join orders o on o.customer_id=c.id and o.status='paid' where c.id in(select customer_id from newsletter where opted_in=1) and (c.country='PH' or c.country='SG') group by c.id,c.name having sum(o.total)>1000 order by spent desc limit 20;",
  },
];
